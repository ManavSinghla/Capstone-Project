import React from 'react';
import {
  Edit3,
  RotateCcw,
  Sparkles,
  AlertTriangle,
  DollarSign,
  Scale,
  Calendar,
  Building,
  Globe,
  PhoneCall,
  Tag,
} from './Icons';

export default function HITLDeclarationEditor({
  declarations = {},
  onFieldChange,
  onResetField,
  onFieldHover,
  selectedFieldKey,
  isEvaluating = false,
}) {
  const fields = [
    {
      key: 'generic_name',
      label: 'Generic / Common Name of Commodity',
      icon: Tag,
      ruleCode: 'Rule 6(1)(b)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="mt-2">
            <input
              type="text"
              aria-label="Generic or common name of commodity"
              value={val.name || ''}
              onChange={(e) =>
                onFieldChange('generic_name', {
                  ...val,
                  name: e.target.value,
                })
              }
              className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="e.g. Glucose Biscuits, Potato Chips"
            />
          </div>
        );
      },
    },
    {
      key: 'mrp',
      label: 'Maximum Retail Price (MRP)',
      icon: DollarSign,
      ruleCode: 'Rule 6(1)(e)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="space-y-2 mt-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-xs text-slate-500 font-semibold">₹</span>
                <input
                  type="number"
                  aria-label="MRP amount in INR"
                  step="0.5"
                  min="0"
                  value={val.amount ?? ''}
                  onChange={(e) =>
                    onFieldChange('mrp', {
                      ...val,
                      currency: 'INR',
                      amount: e.target.value === '' ? 0 : parseFloat(e.target.value) || 0,
                    })
                  }
                  className="w-28 sm:w-32 text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
                  placeholder="Amount"
                />
              </div>
              <label className="flex items-center gap-1.5 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(val.inclTaxes)}
                  onChange={(e) =>
                    onFieldChange('mrp', {
                      ...val,
                      currency: 'INR',
                      inclTaxes: e.target.checked,
                    })
                  }
                  className="rounded text-blue-600 focus:ring-blue-500"
                />
                <span className="font-medium text-[11px]">
                  Includes all taxes (Mandatory)
                </span>
              </label>
            </div>
          </div>
        );
      },
    },
    {
      key: 'unit_sale_price',
      label: 'Unit Sale Price (USP)',
      icon: Scale,
      ruleCode: 'Rule 6(11)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs text-slate-500 font-semibold">₹</span>
              <input
                type="number"
                aria-label="Unit sale price amount"
                step="0.01"
                min="0"
                value={val.amount ?? ''}
                onChange={(e) =>
                  onFieldChange('unit_sale_price', {
                    ...val,
                    baseUnit: val.baseUnit || 'g',
                    amount: e.target.value === '' ? 0 : parseFloat(e.target.value) || 0,
                  })
                }
                className="w-24 text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
                placeholder="0.00"
              />
            </div>
            <span className="text-xs text-slate-500">per</span>
            <select
              aria-label="Unit sale price base unit"
              value={val.baseUnit || 'g'}
              onChange={(e) =>
                onFieldChange('unit_sale_price', {
                  ...val,
                  baseUnit: e.target.value,
                })
              }
              className="text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
            >
              <option value="g">1 g (gram)</option>
              <option value="kg">1 kg (kilogram)</option>
              <option value="ml">1 ml (millilitre)</option>
              <option value="l">1 L (litre)</option>
              <option value="cm">1 cm (centimetre)</option>
              <option value="m">1 m (metre)</option>
              <option value="number">1 number (unit)</option>
            </select>
          </div>
        );
      },
    },
    {
      key: 'net_quantity',
      label: 'Net Quantity',
      icon: Scale,
      ruleCode: 'Rule 6(1)(c)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <input
              type="number"
              aria-label="Net quantity magnitude"
              step="0.1"
              min="0"
              value={val.magnitude ?? ''}
              onChange={(e) =>
                onFieldChange('net_quantity', {
                  ...val,
                  unit: val.unit || 'g',
                  isStandardUnit: true,
                  magnitude: e.target.value === '' ? 0 : parseFloat(e.target.value) || 0,
                })
              }
              className="w-24 text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="Quantity"
            />
            <select
              aria-label="Net quantity unit"
              value={val.unit || 'g'}
              onChange={(e) =>
                onFieldChange('net_quantity', {
                  ...val,
                  unit: e.target.value,
                  isStandardUnit: true,
                })
              }
              className="text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
            >
              <option value="g">g (grams)</option>
              <option value="kg">kg (kilograms)</option>
              <option value="ml">ml (millilitres)</option>
              <option value="l">L (litres)</option>
              <option value="cm">cm (centimetres)</option>
              <option value="m">m (metres)</option>
              <option value="number">number / count</option>
            </select>
          </div>
        );
      },
    },
    {
      key: 'mfg_date',
      label: 'Month & Year of Manufacture / Packing',
      icon: Calendar,
      ruleCode: 'Rule 6(1)(d)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <span className="text-xs text-slate-500">Month:</span>
            <input
              type="number"
              aria-label="Manufacturing month"
              min="1"
              max="12"
              value={val.month ?? ''}
              onChange={(e) => {
                const m = e.target.value === '' ? null : parseInt(e.target.value, 10);
                onFieldChange('mfg_date', {
                  ...val,
                  month: m,
                  formatted: m && val.year ? `${String(m).padStart(2, '0')}/${val.year}` : '',
                });
              }}
              className="w-16 text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="MM"
            />
            <span className="text-xs text-slate-500">Year:</span>
            <input
              type="number"
              aria-label="Manufacturing year"
              min="2015"
              max="2035"
              value={val.year ?? ''}
              onChange={(e) => {
                const y = e.target.value === '' ? null : parseInt(e.target.value, 10);
                onFieldChange('mfg_date', {
                  ...val,
                  year: y,
                  formatted: val.month && y ? `${String(val.month).padStart(2, '0')}/${y}` : '',
                });
              }}
              className="w-20 text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="YYYY"
            />
          </div>
        );
      },
    },
    {
      key: 'expiry_date',
      label: 'Expiry Date / Best Before',
      icon: Calendar,
      ruleCode: 'Rule 6(1)(da)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="mt-2">
            <input
              type="text"
              aria-label="Expiry date or best before statement"
              value={val.formatted || ''}
              onChange={(e) =>
                onFieldChange('expiry_date', {
                  ...val,
                  formatted: e.target.value,
                })
              }
              className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="e.g. Best Before 6 Months from Mfg, or 10/2027"
            />
          </div>
        );
      },
    },
    {
      key: 'manufacturer',
      label: 'Manufacturer / Packer / Importer Name & Address',
      icon: Building,
      ruleCode: 'Rule 6(1)(a)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="space-y-2 mt-2">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div className="sm:col-span-2">
                <label htmlFor="hitl-mfg-name" className="block text-[10px] text-slate-500 mb-0.5">
                  Entity / Company Name:
                </label>
                <input
                  id="hitl-mfg-name"
                  type="text"
                  value={val.name || ''}
                  onChange={(e) =>
                    onFieldChange('manufacturer', {
                      ...val,
                      name: e.target.value,
                    })
                  }
                  className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                  placeholder="e.g. Parle Products Pvt Ltd"
                />
              </div>
              <div>
                <label htmlFor="hitl-mfg-role" className="block text-[10px] text-slate-500 mb-0.5">
                  Declared Role:
                </label>
                <select
                  id="hitl-mfg-role"
                  aria-label="Manufacturer or importer role"
                  value={val.role || 'manufacturer'}
                  onChange={(e) =>
                    onFieldChange('manufacturer', {
                      ...val,
                      role: e.target.value,
                    })
                  }
                  className="w-full text-xs px-2 py-1.5 border border-slate-200 rounded-md bg-white focus:ring-1 focus:ring-blue-500 focus:outline-none"
                >
                  <option value="manufacturer">Manufacturer</option>
                  <option value="packer">Packer</option>
                  <option value="marketer">Marketer</option>
                  <option value="importer">Importer</option>
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="hitl-mfg-address" className="block text-[10px] text-slate-500 mb-0.5">
                Complete Postal Address:
              </label>
              <textarea
                id="hitl-mfg-address"
                rows="2"
                value={val.address || ''}
                onChange={(e) =>
                  onFieldChange('manufacturer', {
                    ...val,
                    address: e.target.value,
                  })
                }
                className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
                placeholder="Factory / importer address, street, city..."
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[11px] text-slate-600 font-medium">
                PIN Code (Mandatory):
              </span>
              <input
                type="text"
                aria-label="6-digit Indian PIN code"
                maxLength="6"
                value={val.pincode || ''}
                onChange={(e) => {
                  const p = e.target.value.replace(/\D/g, '').slice(0, 6);
                  onFieldChange('manufacturer', {
                    ...val,
                    pincode: p,
                    hasPincode: /^[1-9][0-9]{5}$/.test(p),
                  });
                }}
                className={`w-24 text-xs px-2 py-1 border rounded-md font-mono ${
                  /^[1-9][0-9]{5}$/.test(val.pincode || '')
                    ? 'border-emerald-300 bg-emerald-50 text-emerald-800'
                    : 'border-amber-300 bg-amber-50 text-amber-800'
                }`}
                placeholder="6 digits"
              />
            </div>
          </div>
        );
      },
    },
    {
      key: 'country_of_origin',
      label: 'Country of Origin',
      icon: Globe,
      ruleCode: 'Rule 6(1)(aa)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <input
              type="text"
              aria-label="Country of origin"
              value={val.country || ''}
              onChange={(e) =>
                onFieldChange('country_of_origin', {
                  ...val,
                  country: e.target.value,
                  isDomestic: /^india$/i.test(e.target.value.trim()),
                })
              }
              className="w-40 text-xs px-2.5 py-1.5 border border-slate-200 rounded-md focus:ring-1 focus:ring-blue-500 focus:outline-none"
              placeholder="e.g. India, Germany"
            />
            {val.country && (
              <span
                className={`text-[10px] px-2 py-0.5 rounded font-medium ${
                  val.isDomestic
                    ? 'bg-blue-50 text-blue-700 border border-blue-200'
                    : 'bg-purple-50 text-purple-700 border border-purple-200'
                }`}
              >
                {val.isDomestic ? 'Domestic Commodity' : 'Imported Commodity'}
              </span>
            )}
          </div>
        );
      },
    },
    {
      key: 'customer_care',
      label: 'Consumer Care Contact Details',
      icon: PhoneCall,
      ruleCode: 'Rule 6(2)',
      renderEditor: (decl) => {
        const val = decl.normalizedValue || {};
        return (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2">
            <div>
              <label htmlFor="hitl-care-phone" className="block text-[10px] text-slate-500 mb-0.5">
                Helpline / Mobile:
              </label>
              <input
                id="hitl-care-phone"
                type="text"
                value={val.phone || ''}
                onChange={(e) =>
                  onFieldChange('customer_care', {
                    ...val,
                    phone: e.target.value,
                  })
                }
                className="w-full text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
                placeholder="1800 22 7700"
              />
            </div>
            <div>
              <label htmlFor="hitl-care-email" className="block text-[10px] text-slate-500 mb-0.5">
                Support Email:
              </label>
              <input
                id="hitl-care-email"
                type="email"
                value={val.email || ''}
                onChange={(e) =>
                  onFieldChange('customer_care', {
                    ...val,
                    email: e.target.value,
                  })
                }
                className="w-full text-xs px-2 py-1.5 border border-slate-200 rounded-md font-mono focus:ring-1 focus:ring-blue-500 focus:outline-none"
                placeholder="care@brand.com"
              />
            </div>
          </div>
        );
      },
    },
  ];

  return (
    <div className="bg-white rounded-xl border border-slate-200 shadow-xs flex flex-col overflow-hidden">
      {/* Header */}
      <div className="px-4 sm:px-5 py-3.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
            <Edit3 className="w-4 h-4 text-blue-600 shrink-0" />
            2. Human-In-The-Loop (HITL) Verification
          </h2>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Edit extracted fields or enter declarations manually — re-evaluated by backend
          </p>
        </div>
        <span
          className={`text-[10px] font-semibold px-2.5 py-0.5 rounded-full border shrink-0 ${
            isEvaluating
              ? 'bg-amber-50 text-amber-800 border-amber-200'
              : 'bg-blue-100 text-blue-800 border-blue-200'
          }`}
        >
          {isEvaluating ? 'Re-evaluating...' : 'Backend Sync Ready'}
        </span>
      </div>

      {/* Field Cards List */}
      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 divide-y divide-slate-100 max-h-[540px]">
        {fields.map(({ key, label, icon: Icon, ruleCode, renderEditor }) => {
          const decl = declarations[key] || {
            rawText: '',
            confidence: 0,
            normalizedValue: {},
          };
          const isOverridden = Boolean(decl.isUserOverridden);
          const isSelected = selectedFieldKey === key;
          const isLowConfidence = !isOverridden && decl.confidence > 0 && decl.confidence < 0.8;

          return (
            <div
              key={key}
              onMouseEnter={() => onFieldHover && onFieldHover(key)}
              onMouseLeave={() => onFieldHover && onFieldHover(null)}
              className={`pt-3 first:pt-0 transition-all rounded-lg p-2.5 ${
                isSelected
                  ? 'bg-blue-50/70 ring-1 ring-blue-300'
                  : 'hover:bg-slate-50/70'
              }`}
            >
              {/* Field Header */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <div className="w-6 h-6 shrink-0 rounded bg-slate-100 text-slate-600 flex items-center justify-center">
                    <Icon className="w-3.5 h-3.5" />
                  </div>
                  <div className="min-w-0">
                    <span className="text-xs font-bold text-slate-800 block leading-snug">
                      {label}
                    </span>
                    <span className="text-[10px] font-medium text-slate-400">
                      {ruleCode}
                    </span>
                  </div>
                </div>

                {/* Badges & Actions */}
                <div className="flex items-center gap-1.5 shrink-0">
                  {isOverridden ? (
                    <span className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded bg-blue-100 text-blue-800 border border-blue-300">
                      <Edit3 className="w-2.5 h-2.5" />
                      Inspector Overridden
                    </span>
                  ) : decl.confidence > 0 ? (
                    <span
                      className={`inline-flex items-center gap-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ${
                        isLowConfidence
                          ? 'bg-amber-100 text-amber-800 border border-amber-300'
                          : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                      }`}
                    >
                      <Sparkles className="w-2.5 h-2.5" />
                      {(decl.confidence * 100).toFixed(0)}% OCR
                    </span>
                  ) : (
                    <span className="text-[10px] text-slate-400 font-medium">
                      Not Detected
                    </span>
                  )}

                  {isOverridden && (
                    <button
                      type="button"
                      aria-label={`Reset ${label} to original extracted value`}
                      onClick={() => onResetField && onResetField(key)}
                      className="min-w-[28px] min-h-[28px] p-1 rounded text-slate-500 hover:text-slate-700 hover:bg-slate-200 flex items-center justify-center cursor-pointer"
                      title="Reset to Original OCR Detection"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              {/* Raw OCR Snippet preview */}
              {decl.rawText && (
                <div className="mt-1.5 px-2 py-1 bg-slate-50 rounded text-[11px] font-mono text-slate-600 border border-slate-200/80 flex items-center justify-between gap-2">
                  <span className="truncate min-w-0 flex-1">
                    OCR: "{decl.rawText}"
                  </span>
                  {isLowConfidence && (
                    <span className="text-[10px] font-bold text-amber-600 flex items-center gap-1 shrink-0">
                      <AlertTriangle className="w-3 h-3" /> Needs Review
                    </span>
                  )}
                </div>
              )}

              {/* Dynamic Form Editor */}
              {renderEditor(decl)}
            </div>
          );
        })}
      </div>
    </div>
  );
}
