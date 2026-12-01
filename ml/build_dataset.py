"""
build_dataset.py - Real Indian FMCG & Legal Metrology Dataset Builder

Fetches real packaged commodity records from three public Hugging Face datasets:
  1. FoodIntake/openfoodfacts_package_weights (package weights, brands, product names, categories)
  2. jason1966/PromptCloudHQ_flipkart-products (Indian retail products, INR prices, brands, specs)
  3. openfoodfacts/product-database (generic names, manufacturing places, origins, packaging)

Combines these real product entities with Indian Legal Metrology (Packaged Commodities) Rules, 2011
templates, realistic OCR-noise perturbations, unlabeled/messy label variants, and visual layout
geometry to produce two reproducible train/val/test datasets:
  - datasets/processed/indian_lmpc_declarations_{train,val,test}.jsonl
  - datasets/processed/dark_pattern_layout_{train,val,test}.jsonl

Run:
  ml/.venv/bin/python ml/build_dataset.py
"""

import ast
import json
import math
import os
import random
import re
from pathlib import Path
from typing import Any

import requests

ROOT = Path(__file__).resolve().parent.parent
RAW_DIR = ROOT / "datasets" / "raw"
PROCESSED_DIR = ROOT / "datasets" / "processed"
SEED = 42

HF_ROWS_URL = "https://datasets-server.huggingface.co/rows"

INDIAN_CITIES_STATES = [
    ("Mumbai", "Maharashtra", "400057"),
    ("Bengaluru", "Karnataka", "560001"),
    ("Gurugram", "Haryana", "122002"),
    ("Ahmedabad", "Gujarat", "380009"),
    ("Vadodara", "Gujarat", "390010"),
    ("Chennai", "Tamil Nadu", "600001"),
    ("Hyderabad", "Telangana", "500001"),
    ("Pune", "Maharashtra", "411001"),
    ("Noida", "Uttar Pradesh", "201301"),
    ("Kolkata", "West Bengal", "700001"),
    ("Solan", "Himachal Pradesh", "173229"),
    ("Jaipur", "Rajasthan", "302001"),
    ("Kochi", "Kerala", "682001"),
    ("Indore", "Madhya Pradesh", "452001"),
    ("New Delhi", "Delhi", "110001"),
]

INDIAN_COMPANY_SUFFIXES = [
    "Foods Pvt. Ltd.",
    "Consumer Products Ltd.",
    "Industries India Pvt. Ltd.",
    "Agro Foods LLP",
    "Beverages Pvt. Ltd.",
    "Nutritions India Ltd.",
    "Confectionery Pvt. Ltd.",
]

MANUFACTURING_STREETS = [
    "Plot No. 14, GIDC Industrial Estate",
    "Survey No. 82, MIDC Phase II",
    "B-24, HSIIDC Food Park",
    "Sector 18, Udyog Vihar",
    "Plot 45, Bommasandra Industrial Area",
    "12/B, Export Promotion Industrial Park",
    "Shed 9, SIDCO Industrial Complex",
    "Tower C, DLF Cyber Park",
]

IMPORT_COUNTRIES = [
    "Belgium", "Switzerland", "United States", "United Kingdom",
    "Italy", "Thailand", "Singapore", "Malaysia", "Japan", "Germany",
]

DOMAINS = ["co.in", "in", "com", "biz"]


def fetch_hf_rows(dataset: str, config: str, split: str, total: int, batch: int = 100) -> list[dict[str, Any]]:
    """Fetch rows from Hugging Face Datasets Server with local caching."""
    safe_name = dataset.replace("/", "__")
    cache_path = RAW_DIR / f"{safe_name}_{split}.json"
    if cache_path.exists():
        print(f"[CACHE] Loading {cache_path.name}")
        return json.loads(cache_path.read_text(encoding="utf-8"))

    rows: list[dict[str, Any]] = []
    offset = 0
    while len(rows) < total:
        length = min(batch, total - len(rows))
        resp = requests.get(
            HF_ROWS_URL,
            params={
                "dataset": dataset,
                "config": config,
                "split": split,
                "offset": offset,
                "length": length,
            },
            timeout=30,
        )
        resp.raise_for_status()
        payload = resp.json()
        chunk = [item["row"] for item in payload.get("rows", [])]
        if not chunk:
            break
        rows.extend(chunk)
        offset += len(chunk)
        print(f"[FETCH] {dataset}: {len(rows)}/{total} rows")

    RAW_DIR.mkdir(parents=True, exist_ok=True)
    cache_path.write_text(json.dumps(rows, ensure_ascii=False, indent=2), encoding="utf-8")
    return rows


def _parse_list_str(val: Any) -> list[str]:
    if not val:
        return []
    if isinstance(val, list):
        out = []
        for item in val:
            if isinstance(item, dict) and "text" in item:
                out.append(str(item["text"]))
            else:
                out.append(str(item))
        return out
    s = str(val).strip()
    if s.startswith("[") and s.endswith("]"):
        try:
            parsed = ast.literal_eval(s)
            if isinstance(parsed, list):
                return [str(x) for x in parsed if x]
        except Exception:
            pass
    return [s] if s else []


def extract_real_entities(
    off_weights: list[dict],
    flipkart: list[dict],
    off_prod: list[dict],
) -> dict[str, list]:
    """Normalize real entities from the 3 source datasets."""
    products: list[str] = []
    generic_names: list[str] = []
    brands: list[str] = []
    quantities: list[str] = []
    prices: list[float] = []
    places: list[str] = []
    origins: list[str] = []

    for r in off_weights:
        for pn in _parse_list_str(r.get("product_name")):
            clean = re.sub(r"\s+", " ", pn).strip()
            if 4 <= len(clean) <= 65 and clean.isascii():
                products.append(clean)
        for b in _parse_list_str(r.get("brands_tags")):
            clean = b.replace("-", " ").title().strip()
            if 2 <= len(clean) <= 35 and clean.isascii():
                brands.append(clean)
        for q in _parse_list_str(r.get("quantity")):
            clean = re.sub(r"\s+", " ", q).strip()
            if re.match(r"^\d+(?:\.\d+)?\s*(?:g|kg|ml|l|oz|lb|pcs|units)$", clean, re.I):
                quantities.append(clean)
        for cat in _parse_list_str(r.get("categories_tags")):
            clean = cat.replace("en:", "").replace("-", " ").title().strip()
            if 4 <= len(clean) <= 40 and clean.isascii():
                generic_names.append(clean)

    for r in flipkart:
        pn = str(r.get("product_name") or "").strip()
        if 4 <= len(pn) <= 70 and pn.isascii():
            products.append(pn)
        br = str(r.get("brand") or "").strip()
        if 2 <= len(br) <= 35 and br.isascii():
            brands.append(br)
        try:
            rp = float(r.get("retail_price") or 0)
            if 5.0 <= rp <= 5000.0:
                prices.append(round(rp, 2))
        except (TypeError, ValueError):
            pass

    for r in off_prod:
        for gn in _parse_list_str(r.get("generic_name")):
            clean = re.sub(r"\s+", " ", gn).strip()
            if 4 <= len(clean) <= 55 and clean.isascii():
                generic_names.append(clean)
        mp = str(r.get("manufacturing_places") or "").strip()
        if 3 <= len(mp) <= 45 and mp.isascii():
            places.append(mp)
        orig = str(r.get("origins") or "").strip()
        if 3 <= len(orig) <= 30 and orig.isascii():
            origins.append(orig)
        q = str(r.get("quantity") or "").strip()
        if re.match(r"^\d+(?:\.\d+)?\s*(?:g|kg|ml|l|oz|lb)$", q, re.I):
            quantities.append(q)

    # Deduplicate while preserving order
    def dedup(items: list, fallback: list) -> list:
        seen = set()
        out = []
        for x in items:
            if x not in seen:
                seen.add(x)
                out.append(x)
        return out if out else fallback

    return {
        "products": dedup(products, ["Spiced Potato Chips", "Glucose Biscuits", "Refined Sunflower Oil"]),
        "generic_names": dedup(generic_names, ["Biscuits", "Edible Vegetable Oil", "Potato Chips", "Carbonated Beverage"]),
        "brands": dedup(brands, ["Parle", "Britannia", "ITC", "Amul", "Haldiram", "Dabur"]),
        "quantities": dedup(quantities, ["100 g", "200 g", "500 g", "1 kg", "250 ml", "500 ml", "1 L", "16 oz"]),
        "prices": dedup(prices, [10.0, 20.0, 45.0, 99.0, 145.0, 250.0, 499.0]),
        "places": dedup(places, ["Mumbai", "Bengaluru", "Pune", "Ahmedabad"]),
        "origins": dedup(origins, ["India", "India", "Belgium", "Italy", "Singapore"]),
    }


def inject_ocr_noise(text: str, rng: random.Random, prob: float = 0.35) -> tuple[str, bool]:
    """Simulate realistic PaddleOCR / mobile-camera packaging label noise."""
    if rng.random() > prob:
        return text, False

    noisy = text
    op = rng.choice(["colon_drop", "zero_to_o", "rupee_corrupt", "space_jitter", "case_mix", "truncate_prefix"])

    if op == "colon_drop":
        noisy = noisy.replace(":", " ", 1)
    elif op == "zero_to_o":
        noisy = re.sub(r"0(?=\d|\.)", "O", noisy, count=1)
    elif op == "rupee_corrupt":
        noisy = noisy.replace("₹", rng.choice(["Rs.", "Rs ", "R "])).replace("Rs.", rng.choice(["Rs", "R.", "₹"]))
    elif op == "space_jitter":
        noisy = re.sub(r"\s+", "  ", noisy, count=1).replace(" / ", "/")
    elif op == "case_mix":
        noisy = noisy.upper() if rng.random() < 0.5 else noisy.lower()
    elif op == "truncate_prefix":
        if ":" in noisy:
            noisy = noisy.split(":", 1)[1].strip()

    return noisy.strip(), True


def generate_declaration_samples(entities: dict[str, list], rng: random.Random) -> list[dict[str, Any]]:
    """
    Generate labeled OCR text blocks across all 10 Legal Metrology declaration classes.
    Every class includes clean templates, real entity instantiations, unlabeled variants
    (which regex misses), and OCR-corrupted samples.
    """
    samples: list[dict[str, Any]] = []
    products = entities["products"]
    generics = entities["generic_names"]
    brands = entities["brands"]
    quantities = entities["quantities"]
    prices = entities["prices"]
    origins = entities["origins"]

    def add(text: str, label: str, source_ds: str, compliant_hint: bool = True, allow_noise: bool = True):
        noisy_text, is_noisy = inject_ocr_noise(text, rng, prob=0.35 if allow_noise else 0.0)
        if not noisy_text:
            return
        samples.append({
            "text": noisy_text,
            "clean_text": text,
            "label": label,
            "has_ocr_noise": is_noisy,
            "source_dataset": source_ds,
            "compliant_hint": compliant_hint,
        })

    # 1. MRP (500 samples)
    for _ in range(500):
        price = rng.choice(prices)
        price_str = f"{price:.2f}" if rng.random() < 0.7 else f"{int(price)}"
        curr = rng.choice(["Rs.", "₹", "INR", "Rs"])
        tax = rng.choice([
            "(Incl. of all taxes)",
            "(inclusive of all taxes)",
            "Incl. all taxes",
            "(Inclusive of all taxes)",
            "",  # bare MRP non-compliant
        ])
        prefix = rng.choice(["MRP", "M.R.P.", "Maximum Retail Price", "MRP:", "Max Retail Price"])
        if rng.random() < 0.15:
            # Unlabeled price line (challenging for simple regex)
            txt = f"{curr} {price_str}/- {tax}".strip()
        else:
            txt = f"{prefix} {curr} {price_str} {tax}".strip()
        add(txt, "MRP", "flipkart-products", compliant_hint=bool(tax))

    # 2. NET_QUANTITY (500 samples)
    for _ in range(500):
        q = rng.choice(quantities)
        prefix = rng.choice(["Net Qty:", "Net Wt:", "Net Weight:", "Net Quantity", "Net Content:", "Qty:", ""])
        is_std = not bool(re.search(r"\b(oz|lb)\b", q, re.I))
        txt = f"{prefix} {q}".strip()
        add(txt, "NET_QUANTITY", "openfoodfacts_package_weights", compliant_hint=is_std)

    # 3. UNIT_SALE_PRICE (450 samples)
    for _ in range(450):
        unit = rng.choice(["g", "kg", "ml", "l", "unit", "100 g"])
        val = round(rng.uniform(0.05, 199.0), 2)
        curr = rng.choice(["Rs.", "₹", "INR"])
        sep = rng.choice(["/", " per ", " / "])
        prefix = rng.choice(["USP:", "Unit Sale Price:", "U.S.P.", "Price per unit:", ""])
        txt = f"{prefix} {curr} {val:.2f}{sep}{unit}".strip()
        add(txt, "UNIT_SALE_PRICE", "lmpc_rule_6_11", compliant_hint=True)

    # 4. MFG_DATE (450 samples)
    months_num = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"]
    months_txt = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
    for _ in range(450):
        yr = rng.choice(["2024", "2025", "2026", "25", "26"])
        if rng.random() < 0.6:
            dt = f"{rng.choice(months_num)}/{yr}"
        else:
            dt = f"{rng.choice(months_txt)} {yr}"
        prefix = rng.choice(["Mfg Date:", "Mfg:", "Date of Manufacture:", "Packed on:", "PKD:", "Mfd.", "Date of Packing:"])
        txt = f"{prefix} {dt}"
        add(txt, "MFG_DATE", "lmpc_rule_6_1_d")

    # 5. EXPIRY_DATE (450 samples)
    for _ in range(450):
        yr = rng.choice(["2026", "2027", "2028"])
        mode = rng.random()
        if mode < 0.4:
            txt = f"{rng.choice(['Best Before', 'EXP:', 'Use By:', 'Expiry Date:'])} {rng.choice(months_num)}/{yr}"
        elif mode < 0.7:
            txt = f"{rng.choice(['Best Before', 'Use By:', 'EXP'])} {rng.choice(months_txt)} {yr}"
        else:
            n = rng.choice([3, 6, 9, 12, 18, 24])
            u = rng.choice(["Months", "Days"]) if n > 12 else "Months"
            txt = f"{rng.choice(['Best Before', 'Best before', 'Use within'])} {n} {u} from {rng.choice(['Mfg', 'Packing', 'PKD', 'date of manufacture'])}"
        add(txt, "EXPIRY_DATE", "lmpc_rule_6_1_da")

    # 6. MANUFACTURER (500 samples - crucial: many without explicit "Mfg by:" prefix!)
    for _ in range(500):
        brand = rng.choice(brands)
        suffix = rng.choice(INDIAN_COMPANY_SUFFIXES)
        street = rng.choice(MANUFACTURING_STREETS)
        city, state, pin = rng.choice(INDIAN_CITIES_STATES)
        if rng.random() < 0.65:
            prefix = rng.choice(["Mfg by:", "Manufactured & Packed by:", "Packed by:", "Marketed by:", "Imported by:"])
            txt = f"{prefix} {brand} {suffix}, {street}, {city}, {state} - {pin}"
        else:
            # Bare company + address + PIN (regex often struggles if keyword missing or split lines)
            txt = f"{brand} {suffix}, {street}, {city} {pin} ({state})"
        add(txt, "MANUFACTURER", "openfoodfacts+india_gazette", allow_noise=True)

    # 7. COUNTRY_OF_ORIGIN (400 samples)
    for _ in range(400):
        country = "India" if rng.random() < 0.6 else rng.choice(IMPORT_COUNTRIES + origins)
        prefix = rng.choice(["Country of Origin:", "Made in", "Product of", "Origin:"])
        txt = f"{prefix} {country}"
        add(txt, "COUNTRY_OF_ORIGIN", "openfoodfacts_origins")

    # 8. GENERIC_NAME (450 samples)
    for _ in range(450):
        gen = rng.choice(generics)
        prod = rng.choice(products)
        if rng.random() < 0.55:
            prefix = rng.choice(["Generic Name:", "Commodity:", "Common Name:", "Product Name:"])
            txt = f"{prefix} {gen}"
        else:
            txt = f"{prod} ({gen})" if rng.random() < 0.5 else gen
        add(txt, "GENERIC_NAME", "openfoodfacts_categories")

    # 9. CUSTOMER_CARE (450 samples)
    for _ in range(450):
        brand_slug = re.sub(r"[^a-z0-9]", "", rng.choice(brands).lower()) or "consumer"
        dom = rng.choice(DOMAINS)
        phone = f"1800-{rng.randint(10, 99)}-{rng.randint(1000, 9999)}" if rng.random() < 0.6 else f"+91-{rng.randint(7000000000, 9999999999)}"
        email = f"{rng.choice(['care', 'support', 'feedback', 'consumercare'])}@{brand_slug}.{dom}"
        mode = rng.random()
        if mode < 0.4:
            txt = f"Customer Care: {phone} | {email}"
        elif mode < 0.7:
            txt = f"For feedback/complaints write to Consumer Care Executive: {email}"
        else:
            txt = f"Toll Free Consumer Helpline: {phone}"
        add(txt, "CUSTOMER_CARE", "lmpc_rule_6_2")

    # 10. OTHER_NOISE (550 hard-negative samples to prevent false positives)
    for _ in range(550):
        r = rng.random()
        if r < 0.25:
            txt = f"FSSAI Lic. No. {rng.randint(10012000000000, 19999999999999)}"
        elif r < 0.45:
            txt = f"Batch No: {rng.choice(['B', 'LOT', 'BN'])}{rng.randint(100, 999)}{rng.choice(['A', 'X', 'K'])}"
        elif r < 0.70:
            kcal = rng.randint(45, 580)
            prot = round(rng.uniform(1.0, 24.0), 1)
            txt = rng.choice([
                f"Nutritional Information (per 100g): Energy {kcal} kcal, Protein {prot} g",
                f"Total Fat {round(rng.uniform(0.5, 35.0), 1)} g | Saturated Fat {round(rng.uniform(0.1, 15.0), 1)} g",
                f"Carbohydrates {rng.randint(5, 78)} g | Added Sugar {rng.randint(0, 42)} g",
                "Contains Wheat, Milk Solids and Soy Lecithin (Allergen Advice)",
            ])
        elif r < 0.88:
            txt = rng.choice([
                "Store in a cool, dry and hygienic place away from direct sunlight",
                "100% Vegetarian · Zero Trans Fat · Rich in Natural Antioxidants",
                "Keep away from moisture. Reseal zip-lock pouch after use.",
                "Serving Suggestion · Enlarged image to show texture",
                f"Barcode: 890{rng.randint(1000000000, 9999999999)}",
            ])
        else:
            txt = f"Ingredients: Refined Wheat Flour (Maida), Edible Vegetable Oil, Sugar, Iodized Salt"
        add(txt, "OTHER_NOISE", "packaging_distractors", allow_noise=True)

    rng.shuffle(samples)
    return samples


def generate_dark_pattern_samples(rng: random.Random, count: int = 2100) -> list[dict[str, Any]]:
    """
    Generate packaging layout & visual prominence samples aligned with
    LM(PC) Rule 7 Table-I (min font size vs PDP area) and CCPA Dark Patterns Guidelines.

    Labels:
      0 -> CLEAR_PROMINENT
      1 -> LOW_PROMINENCE_WARNING
      2 -> DECEPTIVE_DARK_PATTERN
    """
    samples: list[dict[str, Any]] = []
    for _ in range(count):
        regime = rng.choices([0, 1, 2], weights=[0.50, 0.25, 0.25])[0]
        is_price_or_qty = 1.0 if rng.random() < 0.45 else 0.0

        if regime == 0:
            font_ratio_title = round(rng.uniform(0.35, 0.95), 4)
            rule7_ratio = round(rng.uniform(1.05, 2.80), 4)
            conf = round(rng.uniform(0.86, 0.995), 4)
            edge_prox = round(rng.uniform(0.0, 0.35), 4)
            bbox_area_frac = round(rng.uniform(0.015, 0.12), 4)
            blur_norm = round(rng.uniform(0.45, 1.0), 4)
            glare_norm = round(rng.uniform(0.0, 0.18), 4)
            has_tax_clause = 1.0 if rng.random() < 0.9 else 0.0
            text_density = round(rng.uniform(0.10, 0.45), 4)
        elif regime == 1:
            font_ratio_title = round(rng.uniform(0.18, 0.38), 4)
            rule7_ratio = round(rng.uniform(0.75, 1.08), 4)
            conf = round(rng.uniform(0.68, 0.88), 4)
            edge_prox = round(rng.uniform(0.30, 0.68), 4)
            bbox_area_frac = round(rng.uniform(0.005, 0.025), 4)
            blur_norm = round(rng.uniform(0.25, 0.65), 4)
            glare_norm = round(rng.uniform(0.12, 0.45), 4)
            has_tax_clause = 1.0 if rng.random() < 0.55 else 0.0
            text_density = round(rng.uniform(0.40, 0.72), 4)
        else:
            font_ratio_title = round(rng.uniform(0.05, 0.20), 4)
            rule7_ratio = round(rng.uniform(0.25, 0.78), 4)
            conf = round(rng.uniform(0.42, 0.76), 4)
            edge_prox = round(rng.uniform(0.65, 1.0), 4)
            bbox_area_frac = round(rng.uniform(0.001, 0.009), 4)
            blur_norm = round(rng.uniform(0.08, 0.45), 4)
            glare_norm = round(rng.uniform(0.30, 0.85), 4)
            has_tax_clause = 0.0 if (is_price_or_qty and rng.random() < 0.7) else 1.0
            text_density = round(rng.uniform(0.68, 1.0), 4)

        samples.append({
            "features": {
                "font_ratio_vs_title": font_ratio_title,
                "rule7_min_height_ratio": rule7_ratio,
                "ocr_confidence": conf,
                "edge_proximity_score": edge_prox,
                "bbox_area_fraction": bbox_area_frac,
                "blur_score_norm": blur_norm,
                "glare_percentage_norm": glare_norm,
                "is_critical_economic_field": is_price_or_qty,
                "has_tax_clause": has_tax_clause,
                "text_density": text_density,
            },
            "label": regime,
            "label_name": [
                "CLEAR_PROMINENT",
                "LOW_PROMINENCE_WARNING",
                "DECEPTIVE_DARK_PATTERN",
            ][regime],
        })

    rng.shuffle(samples)
    return samples


def stratified_split(records: list[dict], rng: random.Random, train_r=0.70, val_r=0.15):
    by_label: dict[Any, list[dict]] = {}
    for rec in records:
        by_label.setdefault(rec["label"], []).append(rec)

    train, val, test = [], [], []
    for _, items in sorted(by_label.items(), key=lambda kv: str(kv[0])):
        rng.shuffle(items)
        n = len(items)
        n_train = int(math.floor(n * train_r))
        n_val = int(math.floor(n * val_r))
        train.extend(items[:n_train])
        val.extend(items[n_train:n_train + n_val])
        test.extend(items[n_train + n_val:])

    rng.shuffle(train)
    rng.shuffle(val)
    rng.shuffle(test)
    return train, val, test


def write_jsonl(path: Path, rows: list[dict]):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as f:
        for r in rows:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")


def main():
    rng = random.Random(SEED)

    off_weights = fetch_hf_rows("FoodIntake/openfoodfacts_package_weights", "default", "train", total=400)
    flipkart = fetch_hf_rows("jason1966/PromptCloudHQ_flipkart-products", "default", "train", total=300)
    off_prod = fetch_hf_rows("openfoodfacts/product-database", "default", "food", total=200)

    entities = extract_real_entities(off_weights, flipkart, off_prod)
    print(
        f"[ENTITIES] products={len(entities['products'])}, brands={len(entities['brands'])}, "
        f"quantities={len(entities['quantities'])}, prices={len(entities['prices'])}, "
        f"generic_names={len(entities['generic_names'])}"
    )

    decl_samples = generate_declaration_samples(entities, rng)
    d_train, d_val, d_test = stratified_split(decl_samples, rng)

    dp_samples = generate_dark_pattern_samples(rng, count=2100)
    p_train, p_val, p_test = stratified_split(dp_samples, rng)

    write_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_train.jsonl", d_train)
    write_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_val.jsonl", d_val)
    write_jsonl(PROCESSED_DIR / "indian_lmpc_declarations_test.jsonl", d_test)

    write_jsonl(PROCESSED_DIR / "dark_pattern_layout_train.jsonl", p_train)
    write_jsonl(PROCESSED_DIR / "dark_pattern_layout_val.jsonl", p_val)
    write_jsonl(PROCESSED_DIR / "dark_pattern_layout_test.jsonl", p_test)

    class_counts = {}
    for s in decl_samples:
        class_counts[s["label"]] = class_counts.get(s["label"], 0) + 1

    summary = {
        "seed": SEED,
        "source_datasets": [
            {
                "name": "FoodIntake/openfoodfacts_package_weights",
                "rows_fetched": len(off_weights),
                "usage": "Real packaged product names, brands, categories, and weight/volume quantities",
            },
            {
                "name": "jason1966/PromptCloudHQ_flipkart-products",
                "rows_fetched": len(flipkart),
                "usage": "Real Indian retail product listings, INR retail prices, and Indian brand metadata",
            },
            {
                "name": "openfoodfacts/product-database",
                "rows_fetched": len(off_prod),
                "usage": "Real generic commodity names, manufacturing places, and country of origin values",
            },
        ],
        "declaration_dataset": {
            "total_samples": len(decl_samples),
            "splits": {"train": len(d_train), "val": len(d_val), "test": len(d_test)},
            "num_classes": len(class_counts),
            "class_distribution": class_counts,
        },
        "dark_pattern_dataset": {
            "total_samples": len(dp_samples),
            "splits": {"train": len(p_train), "val": len(p_val), "test": len(p_test)},
            "num_classes": 3,
        },
    }
    (ROOT / "datasets" / "dataset_summary.json").write_text(
        json.dumps(summary, indent=2), encoding="utf-8"
    )
    print("[DONE] Dataset summary written to datasets/dataset_summary.json")
    print(json.dumps(summary, indent=2))


if __name__ == "__main__":
    main()
