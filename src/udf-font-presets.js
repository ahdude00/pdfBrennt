export const udfFontPresets = [
  { family: "Times New Roman", fallback: "Liberation Serif" },
  { family: "Arial", fallback: "Liberation Sans" },
];

export const defaultUdfFontFamily = udfFontPresets[0].family;

// Font families are compared by this key.
export function udfFontFamilyKey(family) {
  return (family ?? "").normalize("NFC").trim().replace(/\s+/gu, " ").toLowerCase();
}
