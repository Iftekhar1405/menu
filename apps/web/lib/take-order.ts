import type { PublicMenu } from "@menu/shared";

/** One thing that can be ordered: a dish, or one size of it. */
export interface Choice {
  key: string;
  itemId: string;
  variantId: string | null;
  name: string;
  size: string | null;
  price: string;
}

export interface ChoiceGroup {
  id: string;
  name: string;
  choices: Choice[];
}

/** The menu as a list to order from, sizes and all, narrowed to what was typed. */
export function choicesIn(menu: PublicMenu, query = ""): ChoiceGroup[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return menu.categories
    .map((c) => ({
      id: c.id,
      name: c.name,
      choices: c.items
        .flatMap((i): Choice[] => {
          const one = (variantId: string | null, size: string | null, price: string): Choice => ({
            key: `${i.id}:${variantId ?? ""}`, itemId: i.id, variantId, name: i.name, size, price,
          });
          // A dish may have a price of its own and sizes besides.
          return [
            ...(i.price !== null ? [one(null, null, i.price)] : []),
            ...i.variants.map((v) => one(v.id, v.name, v.price)),
          ];
        })
        .filter((x) => {
          const text = `${x.name} ${x.size ?? ""} ${c.name}`.toLowerCase();
          return words.every((w) => text.includes(w));
        }),
    }))
    .filter((g) => g.choices.length > 0);
}
