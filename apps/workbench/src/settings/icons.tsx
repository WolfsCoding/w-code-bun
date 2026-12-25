import type { SVGProps } from "react";

const line = (props: SVGProps<SVGSVGElement>) => (
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={2}
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
    className="lunicon"
    {...props}
  />
);
export const LockOpen = () => line({ children: <path d="M5 11h14v10H5zM8 11V7a4 4 0 0 1 7.8-1.2" /> });
export const CircleArrowUp = () =>
  line({ children: <path d="M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18M12 16V8M8.5 11.5 12 8l3.5 3.5" /> });
