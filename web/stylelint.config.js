// The design-token rules a script can check (web/README.md, "Styling and the design tokens"):
// spacing comes from the --s-* steps, never a rem typed in, and the theme has no radii.
export default {
  rules: {
    "declaration-property-unit-disallowed-list": [
      { "/^(margin|padding|inset|gap|row-gap|column-gap|top|right|bottom|left)/": ["rem"] },
      { message: "Spacing is a design step: use var(--s-N), not a rem length (web/README.md)." },
    ],
    "property-disallowed-list": [
      ["border-radius"],
      { message: "The theme clears radii; a radius is a design decision (web/README.md)." },
    ],
  },
};
