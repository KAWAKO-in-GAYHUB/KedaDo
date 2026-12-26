import {
  SchemeTonalSpot,
  Hct,
  argbFromHex,
  hexFromArgb,
} from "@material/material-color-utilities";
export function scheme(seed, dark) {
  const palette = new SchemeTonalSpot(Hct.fromInt(argbFromHex(seed)), dark, 0);
  return Object.fromEntries(
    [
      "surface",
      "surfaceContainerLow",
      "surfaceContainerLowest",
      "surfaceContainer",
      "surfaceContainerHigh",
      "outlineVariant",
      "outline",
      "onSurface",
      "onSurfaceVariant",
      "primary",
      "onPrimary",
      "primaryContainer",
      "error",
      "errorContainer",
      "tertiary",
      "tertiaryContainer",
    ].map((key) => [key, hexFromArgb(palette[key])]),
  );
}
