import "./ui.css";

type Props = {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  size?: "sm";
  disabled?: boolean;
};
/** The app's switch, for a setting that applies at once. */
export const Switch = ({ label, checked, onChange, size, disabled }: Props) => (
  <button
    type="button"
    role="switch"
    className="wc-switch"
    aria-label={label}
    aria-checked={checked}
    data-size={size}
    disabled={disabled}
    onClick={() => onChange(!checked)}
  >
    <span />
  </button>
);
