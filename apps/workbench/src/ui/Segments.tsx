import "./ui.css";

type Props<Value> = {
  label: string;
  value: Value | undefined;
  options: readonly (readonly [Value, string])[];
  onChange: (value: Value) => void;
  /** Spreads the choices over the whole width. */
  fill?: boolean;
  disabled?: boolean;
};
/** A few choices side by side, one of them on. */
export const Segments = <Value extends string>({
  label,
  value,
  options,
  onChange,
  fill,
  disabled,
}: Props<Value>) => (
  <div className="wc-segments" role="group" aria-label={label} data-fill={fill}>
    {options.map(([key, text]) => (
      <button
        key={key}
        type="button"
        aria-pressed={key === value}
        disabled={disabled}
        onClick={() => onChange(key)}
      >
        {text}
      </button>
    ))}
  </div>
);
