// The safety rules. Plain code: no AI can talk its way past them.
export const LARGE_ORDER = 2000; // rupees

export type Eater = { diet: "veg" | "jain" | "eggetarian" | "nonveg"; allergens: string[] };
export type Food = { veg_type: "veg" | "egg" | "nonveg"; jain_friendly: boolean; allergens: string[] };

/** Why this person must not get this dish, or null if it is safe. */
export function blockedReason(eater: Eater, food: Food): string | null {
  const allergic = food.allergens.filter((a) => eater.allergens.includes(a));
  if (allergic.length) return `Contains your allergen: ${allergic.join(", ")}`;

  // Listing what is allowed means an unknown diet is blocked, not allowed.
  const allowed =
    eater.diet === "nonveg" ||
    (eater.diet === "eggetarian" && food.veg_type !== "nonveg") ||
    (eater.diet === "veg" && food.veg_type === "veg") ||
    (eater.diet === "jain" && food.veg_type === "veg" && food.jain_friendly);
  return allowed ? null : `Not allowed in your ${eater.diet} diet`;
}