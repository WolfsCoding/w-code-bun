const MB = 1024 * 1024;

/** What a guest may send along: files in a message, and bytes in one and in all that wait. */
export const guestFileLimits = { count: 4, message: 10 * MB, waiting: 20 * MB };
