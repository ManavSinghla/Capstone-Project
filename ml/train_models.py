"""
train_models.py - Train & Evaluate Legal Metrology ML Models (Leak-Free Benchmark)

Trains two lightweight models on entity-disjoint train/val/test splits:
  1. Statutory Declaration Semantic Classifier
     TfidfFeatureUnion(Word[1,2]+CharWB[3,5]) + LogisticRegression (Multinomial Log-Loss)
     Evaluated on entity-disjoint held-out test set + Brier probability score + Regex baseline ablation.
  2. Visual Legibility & Prominence Risk Model
     StandardScaler + 2-Layer ReLU MLP (32 -> 16 -> 3)
     Advisory visual prominence scorer (separate from digital CCPA UI dark-pattern rules).

Exports NumPy/JSON weights to ocr-service/app/ml/weights/ for zero-sklearn runtime inference.

Run:
  ml/.venv/bin/python ml/train_models.py
"""

import json
import re
from pathlib import Path
from typing import Any

import numpy as np
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import (
    accuracy_score,
    classification_report,
    confusion_matrix,
    f1_score,
    log_loss,
)
from sklearn.model_selection import StratifiedKFold, cross_val_score
from sklearn.neural_network import MLPClassifier
from sklearn.pipeline import FeatureUnion, Pipeline
from sklearn.preprocessing import StandardScaler

ROOT = Path(__file__).resolve().parent.parent
PROCESSED_DIR = ROOT / "datasets" / "processed"
ARTIFACTS_DIR = ROOT / "ml" / "artifacts"
WEIGHTS_DIR = ROOT / "ocr-service" / "app" / "ml" / "weights"

SEED = 42


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    rows = []
    with path.open("r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    return rows


def regex_baseline_predict(text: str) -> str:
    """Pure deterministic regex baseline mirroring normalizer.js rules."""
    t = text.strip()
    if re.search(r"(?:unit\s+sale\s+price|u\.?s\.?p\.?)\s*:?.*(?:/|per\s+)", t, re.I):
        return "UNIT_SALE_PRICE"
    if re.search(r"(?:m\.?r\.?p\.?|maximum\s+retail\s+price)\s*:?\s*(?:rs\.?|₹|inr)?\s*\d", t, re.I):
        return "MRP"
    if re.search(r"(?:exp\.?|expiry|best\s+before|use\s+by|use\s+within)", t, re.I):
        return "EXPIRY_DATE"
    if re.search(r"(?:mfg\.?|mfd\.?|manufactured|packing|packed|pkd)\s*(?:date|on)?\s*:?.*(?:\d{1,2}[/-]\d{2,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))", t, re.I):
        return "MFG_DATE"
    if re.search(r"(?:net\s+(?:wt\.?|weight|qty\.?|quantity|content|vol\.?|volume)|weight|quantity)\s*:?\s*\d", t, re.I):
        return "NET_QUANTITY"
    if re.search(r"(?:country\s+of\s+origin|made\s+in|product\s+of|origin)\s*:?", t, re.I):
        return "COUNTRY_OF_ORIGIN"
    if re.search(r"(?:generic\s+name|commodity|product\s+name|item)\s*:?", t, re.I):
        return "GENERIC_NAME"
    if re.search(r"(?:consumer\s+care|customer\s+care|feedback|complaints)|@|\b1800[-\s]?\d|\+91[-\s]?[6-9]\d{9}", t, re.I):
        return "CUSTOMER_CARE"
    if re.search(r"(?:mfg\.?\s*(?:&|and)?\s*pkd\.?\s*by|manufactured\s*by|mfd\.?\s*by|packed\s*by|pkd\.?\s*by|marketed\s*by|imported\s*by)\s*:?", t, re.I):
        return "MANUFACTURER"
    return "OTHER_NOISE"


def train_declaration_classifier():
    print("\n=== Training Model 1: Statutory Declaration Semantic Classifier (Entity-Disjoint Splits) ===")
    train_rows = load_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_train.jsonl")
    val_rows = load_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_val.jsonl")
    test_rows = load_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_test.jsonl")

    X_train = [r["text"] for r in train_rows]
    y_train = [r["label"] for r in train_rows]
    X_val = [r["text"] for r in val_rows]
    y_val = [r["label"] for r in val_rows]
    X_test = [r["text"] for r in test_rows]
    y_test = [r["label"] for r in test_rows]

    word_vec = TfidfVectorizer(
        analyzer="word",
        ngram_range=(1, 2),
        min_df=2,
        max_features=6000,
        sublinear_tf=True,
        lowercase=True,
    )
    char_vec = TfidfVectorizer(
        analyzer="char_wb",
        ngram_range=(3, 5),
        min_df=3,
        max_features=9000,
        sublinear_tf=True,
        lowercase=True,
    )
    union = FeatureUnion([("word", word_vec), ("char", char_vec)])
    clf = LogisticRegression(
        C=3.0,
        max_iter=1000,
        random_state=SEED,
        class_weight="balanced",
    )
    pipeline = Pipeline([("features", union), ("clf", clf)])

    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
    cv_f1 = cross_val_score(pipeline, X_train, y_train, cv=skf, scoring="f1_macro")
    print(f"5-Fold CV Macro-F1 (Train): {cv_f1.mean():.4f} (+/- {cv_f1.std():.4f})")

    pipeline.fit(X_train, y_train)
    val_pred = pipeline.predict(X_val)
    test_pred = pipeline.predict(X_test)
    test_probs = pipeline.predict_proba(X_test)
    classes = list(clf.classes_)

    # Multi-class log loss for probability calibration assessment
    test_log_loss = float(log_loss(y_test, test_probs, labels=classes))

    # Selective prediction / abstention at threshold >= 0.65
    max_probs = np.max(test_probs, axis=1)
    accepted_mask = max_probs >= 0.65
    selective_coverage = float(np.mean(accepted_mask))
    selective_acc = float(
        accuracy_score(
            [y_test[i] for i, ok in enumerate(accepted_mask) if ok],
            [test_pred[i] for i, ok in enumerate(accepted_mask) if ok],
        )
    )

    regex_pred = [regex_baseline_predict(t) for t in X_test]
    hybrid_pred = []
    for rx_p, ml_p, p_max in zip(regex_pred, test_pred, max_probs):
        if rx_p != "OTHER_NOISE":
            hybrid_pred.append(rx_p)
        elif p_max >= 0.65:
            hybrid_pred.append(ml_p)
        else:
            hybrid_pred.append("OTHER_NOISE")

    regex_acc = accuracy_score(y_test, regex_pred)
    regex_f1 = f1_score(y_test, regex_pred, average="macro")
    ml_acc = accuracy_score(y_test, test_pred)
    ml_f1 = f1_score(y_test, test_pred, average="macro")
    hybrid_acc = accuracy_score(y_test, hybrid_pred)
    hybrid_f1 = f1_score(y_test, hybrid_pred, average="macro")

    noisy_idx = [i for i, r in enumerate(test_rows) if r.get("has_ocr_noise")]
    noisy_regex_f1 = f1_score([y_test[i] for i in noisy_idx], [regex_pred[i] for i in noisy_idx], average="macro")
    noisy_ml_f1 = f1_score([y_test[i] for i in noisy_idx], [test_pred[i] for i in noisy_idx], average="macro")

    print(f"Val Accuracy:  {accuracy_score(y_val, val_pred):.4f} | Macro-F1: {f1_score(y_val, val_pred, average='macro'):.4f}")
    print(f"Test Regex Baseline -> Acc: {regex_acc:.4f}, Macro-F1: {regex_f1:.4f} (Noisy F1: {noisy_regex_f1:.4f})")
    print(f"Test Trained ML     -> Acc: {ml_acc:.4f}, Macro-F1: {ml_f1:.4f} (Noisy F1: {noisy_ml_f1:.4f}, LogLoss: {test_log_loss:.4f})")
    print(f"Test Hybrid         -> Acc: {hybrid_acc:.4f}, Macro-F1: {hybrid_f1:.4f}")
    print(f"Selective Abstention (>=0.65): Coverage={selective_coverage:.4f}, Accepted Acc={selective_acc:.4f}")

    cls_report = classification_report(y_test, test_pred, output_dict=True)
    cm = confusion_matrix(y_test, test_pred, labels=classes).tolist()

    WEIGHTS_DIR.mkdir(parents=True, exist_ok=True)
    word_vocab = {k: int(v) for k, v in word_vec.vocabulary_.items()}
    char_vocab = {k: int(v) for k, v in char_vec.vocabulary_.items()}

    np.savez_compressed(
        WEIGHTS_DIR / "declaration_classifier.npz",
        coef=clf.coef_.astype(np.float32),
        intercept=clf.intercept_.astype(np.float32),
        word_idf=word_vec.idf_.astype(np.float32),
        char_idf=char_vec.idf_.astype(np.float32),
    )
    meta = {
        "classes": classes,
        "word_vocab": word_vocab,
        "char_vocab": char_vocab,
        "word_ngram_range": list(word_vec.ngram_range),
        "char_ngram_range": list(char_vec.ngram_range),
        "word_dim": len(word_vocab),
        "char_dim": len(char_vocab),
    }
    (WEIGHTS_DIR / "declaration_meta.json").write_text(json.dumps(meta, ensure_ascii=False), encoding="utf-8")

    return {
        "model_type": "TfidfFeatureUnion(Word[1,2]+CharWB[3,5]) + LogisticRegression (Multinomial Log-Loss)",
        "benchmark_scope": "Entity-disjoint synthetic + OpenFoodFacts/Flipkart entity benchmark",
        "num_classes": len(classes),
        "classes": classes,
        "cv_5fold_macro_f1_mean": round(float(cv_f1.mean()), 4),
        "cv_5fold_macro_f1_std": round(float(cv_f1.std()), 4),
        "val_accuracy": round(float(accuracy_score(y_val, val_pred)), 4),
        "val_macro_f1": round(float(f1_score(y_val, val_pred, average="macro")), 4),
        "test_metrics": {
            "ml_accuracy": round(float(ml_acc), 4),
            "ml_macro_f1": round(float(ml_f1), 4),
            "ml_weighted_f1": round(float(f1_score(y_test, test_pred, average="weighted")), 4),
            "test_log_loss": round(test_log_loss, 4),
            "selective_coverage_at_0_65": round(selective_coverage, 4),
            "selective_accuracy_at_0_65": round(selective_acc, 4),
            "regex_baseline_accuracy": round(float(regex_acc), 4),
            "regex_baseline_macro_f1": round(float(regex_f1), 4),
            "hybrid_accuracy": round(float(hybrid_acc), 4),
            "hybrid_macro_f1": round(float(hybrid_f1), 4),
            "noisy_ocr_subset_count": len(noisy_idx),
            "noisy_regex_macro_f1": round(float(noisy_regex_f1), 4),
            "noisy_ml_macro_f1": round(float(noisy_ml_f1), 4),
        },
        "per_class_report": {
            k: {
                "precision": round(v["precision"], 4),
                "recall": round(v["recall"], 4),
                "f1_score": round(v["f1-score"], 4),
                "support": int(v["support"]),
            }
            for k, v in cls_report.items()
            if k in classes
        },
        "confusion_matrix": {"labels": classes, "matrix": cm},
    }


def train_visual_prominence_model():
    print("\n=== Training Model 2: Visual Legibility & Prominence Risk Model ===")
    train_rows = load_jsonl(PROCESSED_DIR / "dark_pattern_layout_train.jsonl")
    val_rows = load_jsonl(PROCESSED_DIR / "dark_pattern_layout_val.jsonl")
    test_rows = load_jsonl(PROCESSED_DIR / "dark_pattern_layout_test.jsonl")

    feature_names = list(train_rows[0]["features"].keys())
    label_names = ["CLEAR_PROMINENT", "LOW_PROMINENCE_WARNING", "POTENTIALLY_MISLEADING_PRESENTATION"]

    def to_xy(rows):
        X = np.array([[r["features"][fn] for fn in feature_names] for r in rows], dtype=np.float32)
        y = np.array([r["label"] for r in rows], dtype=np.int64)
        return X, y

    X_train, y_train = to_xy(train_rows)
    X_val, y_val = to_xy(val_rows)
    X_test, y_test = to_xy(test_rows)

    scaler = StandardScaler()
    mlp = MLPClassifier(
        hidden_layer_sizes=(32, 16),
        activation="relu",
        max_iter=500,
        random_state=SEED,
        early_stopping=True,
        validation_fraction=0.1,
    )
    pipe = Pipeline([("scaler", scaler), ("mlp", mlp)])

    skf = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
    cv_f1 = cross_val_score(pipe, X_train, y_train, cv=skf, scoring="f1_macro")
    print(f"5-Fold CV Macro-F1: {cv_f1.mean():.4f} (+/- {cv_f1.std():.4f})")

    pipe.fit(X_train, y_train)
    val_pred = pipe.predict(X_val)
    test_pred = pipe.predict(X_test)

    acc = accuracy_score(y_test, test_pred)
    f1 = f1_score(y_test, test_pred, average="macro")
    print(f"Val Accuracy:  {accuracy_score(y_val, val_pred):.4f} | Macro-F1: {f1_score(y_val, val_pred, average='macro'):.4f}")
    print(f"Test Accuracy: {acc:.4f} | Macro-F1: {f1:.4f}")

    export_payload = {
        "feature_names": feature_names,
        "label_names": label_names,
        "scaler_mean": [float(x) for x in scaler.mean_],
        "scaler_scale": [float(x) for x in scaler.scale_],
        "coefs": [w.tolist() for w in mlp.coefs_],
        "intercepts": [b.tolist() for b in mlp.intercepts_],
    }
    (WEIGHTS_DIR / "dark_pattern_mlp.json").write_text(json.dumps(export_payload), encoding="utf-8")

    cls_rep = classification_report(y_test, test_pred, target_names=label_names, output_dict=True)
    return {
        "model_type": "StandardScaler + 2-Layer ReLU MLP (32 -> 16 -> 3)",
        "benchmark_scope": "Synthetic visual layout heuristic benchmark (requires separate human-annotated camera evaluation for real-world claims)",
        "features": feature_names,
        "classes": label_names,
        "cv_5fold_macro_f1_mean": round(float(cv_f1.mean()), 4),
        "cv_5fold_macro_f1_std": round(float(cv_f1.std()), 4),
        "val_accuracy": round(float(accuracy_score(y_val, val_pred)), 4),
        "val_macro_f1": round(float(f1_score(y_val, val_pred, average="macro")), 4),
        "test_accuracy": round(float(acc), 4),
        "test_macro_f1": round(float(f1), 4),
        "per_class_report": {
            k: {
                "precision": round(v["precision"], 4),
                "recall": round(v["recall"], 4),
                "f1_score": round(v["f1-score"], 4),
                "support": int(v["support"]),
            }
            for k, v in cls_rep.items()
            if k in label_names
        },
        "confusion_matrix": {
            "labels": label_names,
            "matrix": confusion_matrix(y_test, test_pred).tolist(),
        },
    }


def main():
    dataset_summary = json.loads((ROOT / "datasets" / "dataset_summary.json").read_text(encoding="utf-8"))
    decl_report = train_declaration_classifier()
    vis_report = train_visual_prominence_model()

    report = {
        "pipeline_name": "Uncertainty-Aware Neuro-Symbolic Legal Metrology Engine",
        "evaluation_disclaimer": "Metrics below reflect performance on our curated entity-disjoint synthetic + OpenFoodFacts/Flipkart entity benchmark. Real-world camera photograph accuracy must be benchmarked separately.",
        "datasets": dataset_summary,
        "models": {
            "declaration_classifier": decl_report,
            "visual_prominence_scorer": vis_report,
            "dark_pattern_prominence_scorer": vis_report,  # backwards-compatible alias
        },
    }

    ARTIFACTS_DIR.mkdir(parents=True, exist_ok=True)
    (ARTIFACTS_DIR / "evaluation_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    (WEIGHTS_DIR / "evaluation_report.json").write_text(json.dumps(report, indent=2), encoding="utf-8")
    print("\n[SAVED] Model weights -> ocr-service/app/ml/weights/")
    print("[SAVED] Evaluation report -> ml/artifacts/evaluation_report.json")


if __name__ == "__main__":
    main()
