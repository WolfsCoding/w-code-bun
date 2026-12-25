import { useState, type ComponentProps, type ReactNode } from "react";
import { Button } from "./Button";
import { ActionMenu, type MenuItem } from "./popover";

type Props = Omit<ComponentProps<typeof Button>, "onClick"> & {
  label: string;
  items: MenuItem[];
  /** Says what the items are for, above them. */
  header?: ReactNode;
};
/** A button that opens a menu below its right end. */
export function MenuButton({ label, items, header, ...props }: Props) {
  const [menu, open] = useState<{ anchor: HTMLElement; keyboard: boolean }>();
  return (
    <>
      <Button
        {...props}
        aria-haspopup="menu"
        aria-expanded={!!menu}
        onClick={(e) => open(menu ? undefined : { anchor: e.currentTarget, keyboard: e.detail === 0 })}
      />
      {menu && (
        <ActionMenu
          {...menu}
          className="button-menu"
          header={header}
          align="end"
          label={label}
          items={items}
          onClose={() => open(undefined)}
        />
      )}
    </>
  );
}
