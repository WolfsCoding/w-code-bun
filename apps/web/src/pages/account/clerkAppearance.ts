// Adapted from T3 Code apps/web/src/components/clerk/clerkAppearance.ts (licenses/t3code.txt).
import type { ClerkAppearanceTheme } from "@clerk/shared/types";

// Scoped to auth flows: UserProfile reuses formButtonPrimary for destructive confirmations.
const authFlowElements = {
  formButtonPrimary: "auth-primary",
};

export const clerkAppearance = {
  // The unlayered equivalents of T3’s utilities live in account.css.
  cssLayerName: "clerk",
  options: { shimmer: false },
  variables: {
    fontFamily: "inherit",
    borderRadius: "0.5rem",
    // Clerk reuses its primary color for filled buttons and bare links.
    colorPrimary: "var(--accent)",
    colorPrimaryForeground: "var(--bg)",
    colorDanger: "var(--negative)",
    colorSuccess: "var(--positive)",
    colorWarning: "var(--warning)",
    colorNeutral: "var(--fg)",
    colorForeground: "var(--fg)",
    // Clerk's muted token fills the footer; derive an opaque surface instead of stock dark translucency.
    colorMuted: "color-mix(in srgb, var(--bg) 98%, var(--fg))",
    colorMutedForeground: "var(--muted)",
    colorBackground: "var(--bg)",
    colorInputForeground: "var(--fg)",
    colorInput: "var(--input)",
    colorRing: "var(--accent)",
  },
  elements: {
    modalBackdrop: "dialog-backdrop",
    cardBox: "dialog-glass",
    card: "account-card",
    footer: "account-footer",
    header: "account-header",
    headerTitle: "account-title",
    headerSubtitle: "account-subtitle",
    buttonArrowIcon: { display: "none" },
    formFieldErrorText: { color: "var(--negative)" },
    formFieldWarningText: { color: "var(--warning)" },
    formFieldSuccessText: { color: "var(--positive)" },
    otpCodeFieldErrorText: { color: "var(--negative)" },
    otpCodeFieldSuccessText: { color: "var(--positive)" },
  },
  signIn: { elements: authFlowElements },
  signUp: { elements: authFlowElements },
} satisfies ClerkAppearanceTheme;
