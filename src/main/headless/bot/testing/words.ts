/** What tests make of a text for a person. */

/** The sentence that says what happened. Behind it can stand the receipt (receipt.ts). */
export const firstLine = (text: string): string => text.split("\n", 1)[0]!;
