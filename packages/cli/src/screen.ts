/**
 * What reaches a screen may come from a file, a share link or a gateway that somebody else made. A control character in it can move the cursor, wipe
 * the lines above and write a verdict of its own; a bidirectional mark can turn the order of what is read. They are shown as what they are.
 * Everything else, also letters of other scripts and the joiners that they need, stays.
 */
const HIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;
const shown = (c: string): string => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;

/** Text that may have several lines. Of a JSON text it is still the same JSON: these characters stand in its strings only. */
export const plain = (s: string): string => s.replace(HIDDEN, shown);
/** Text that is one line, so that it can begin none of its own. */
export const plainLine = (s: string): string => plain(s).replace(/[\n\t]/g, shown);
