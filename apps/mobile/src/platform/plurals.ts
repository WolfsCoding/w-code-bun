// Hermes can lack this part of Intl, which the workbench's texts use. The app only speaks English.
if (!("PluralRules" in Intl))
  Object.assign(Intl, {
    PluralRules: class {
      select = (count: number) => (count === 1 ? "one" : "other");
    },
  });
