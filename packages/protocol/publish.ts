/** Where the checked out branch can go. */
export type PublishState = {
  /** There is a remote named origin. */
  origin: boolean;
  /** The branch others start from, as far as this checkout knows it. */
  main?: string;
  /** How many commits the checkout has that origin's main branch does not. */
  beyond: number;
  /** The service that hosts origin can open a pull request here. */
  pulls: boolean;
};
