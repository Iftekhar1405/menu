"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  DndContext,
  PointerSensor,
  KeyboardSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { displayPrice, formatMoney } from "@menu/shared";
import { ApiError, api } from "@/lib/api-client";
import { toPreviewMenu } from "@/lib/preview";
import type { Category, Item } from "@/lib/types";
import { useSession } from "@/components/session";
import { useConfirm } from "@/components/confirm";
import { PreviewButton, PreviewRail } from "@/components/menu-preview";
import { Banner, Button, Empty, Input, cx } from "@/components/ui";
import {
  ItemSheet,
  emptyDraft,
  toDraft,
  type ItemDraft,
} from "@/components/menu-builder/item-sheet";

export default function MenuPage() {
  const { current } = useSession();
  const confirm = useConfirm();
  const [categories, setCategories] = useState<Category[]>([]);
  const [loading, setLoading] = useState(true);
  const [draft, setDraft] = useState<ItemDraft | null>(null);
  const [draftIsNew, setDraftIsNew] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [newCategory, setNewCategory] = useState("");
  const [query, setQuery] = useState("");
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    if (!current) return;
    const data = await api.get<Category[]>(`/businesses/${current.id}/menu`);
    setCategories(data);
    setLoading(false);
  }, [current]);

  useEffect(() => {
    void load();
  }, [load]);

  const previewMenu = useMemo(
    () => (current ? toPreviewMenu(current, categories) : null),
    [current, categories],
  );

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const searching = words.length > 0;
  const shown = searching
    ? categories
        .map((c) => ({
          ...c,
          items: c.items.filter((i) => {
            const text = `${i.name} ${i.description ?? ""} ${i.variants.map((v) => v.name).join(" ")} ${c.name}`.toLowerCase();
            return words.every((w) => text.includes(w));
          }),
        }))
        .filter((c) => c.items.length > 0)
    : categories;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  if (!current) return null;

  /**
   * Runs a write, and says so when it fails.
   *
   * A rejected promise in an event handler is invisible: React logs it and
   * the screen keeps whatever state it had. What the owner sees is a button
   * that did nothing — no message, no spinner, the text still sitting in the
   * field — and the only reasonable response is to press it again. On the
   * wifi in a busy restaurant that is a regular occurrence, not an edge case.
   *
   * Reloading afterwards is what puts an optimistic change back when the
   * server refused it.
   */
  async function write(what: string, run: () => Promise<void>) {
    setError(null);
    try {
      await run();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : `Could not ${what}. Try again.`);
      await load().catch(() => undefined);
    }
  }

  function toggleExpanded(id: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  function addDish(categoryId: string) {
    setExpanded((prev) => {
      if (prev.has(categoryId)) return prev;
      const next = new Set(prev);
      next.add(categoryId);
      return next;
    });
    setDraft(emptyDraft(categoryId));
    setDraftIsNew(true);
    setSheetError(null);
  }

  async function addCategory(e: React.FormEvent) {
    e.preventDefault();
    if (!newCategory.trim() || !current) return;
    await write("add that section", async () => {
      await api.post(`/businesses/${current.id}/categories`, {
        name: newCategory.trim(),
        isVisible: true,
      });
      // Cleared only once it is saved, so a failed write leaves the name in
      // the field to try again with rather than discarding what was typed.
      setNewCategory("");
      await load();
    });
  }

  async function saveDraft() {
    if (!draft || !current) return;
    setSaving(true);
    setSheetError(null);

    const body = {
      name: draft.name.trim(),
      categoryId: draft.categoryId,
      price: draft.variants.length > 0 ? null : draft.price ? Number(draft.price) : null,
      description: draft.description.trim() || null,
      isAvailable: draft.isAvailable,
      dietTag: draft.dietTag,
      spiceLevel: draft.spiceLevel,
      prepTimeMins: draft.prepTimeMins ? Number(draft.prepTimeMins) : null,
      ingredients: draft.ingredients.trim() || null,
      allergens: draft.allergens
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean),
      nutrition: cleanNutrition(draft.nutrition),
      taxRate: draft.taxRate ? Number(draft.taxRate) : null,
      variants: draft.variants
        .filter((v) => v.name.trim() && v.price)
        .map((v) => ({ name: v.name.trim(), price: Number(v.price) })),
      photos: draft.photos.map((p) => ({ storagePath: p.storagePath, alt: p.alt })),
    };

    try {
      if (draftIsNew) {
        await api.post(`/businesses/${current.id}/items`, body);
      } else {
        await api.put(`/businesses/${current.id}/items/${draft.id}`, body);
      }
      setDraft(null);
      await load();
    } catch (err) {
      setSheetError(
        err instanceof ApiError ? err.message : "Could not save this dish.",
      );
    } finally {
      setSaving(false);
    }
  }

  async function deleteItem() {
    if (!draft || !current || draftIsNew) return;
    const ok = await confirm({
      title: `Delete "${draft.name}"?`,
      body: "It comes off your menu immediately. Past orders and bills keep their own copy, so nothing already sold is affected.",
      confirmLabel: "Delete dish",
    });
    if (!ok) return;
    await write("delete that dish", async () => {
      await api.del(`/businesses/${current.id}/items/${draft.id}`);
      setDraft(null);
      await load();
    });
  }

  async function reorder(categoryId: string, event: DragEndEvent) {
    const { active, over } = event;
    if (!over || active.id === over.id || !current) return;

    const category = categories.find((c) => c.id === categoryId);
    if (!category) return;

    const oldIndex = category.items.findIndex((i) => i.id === active.id);
    const newIndex = category.items.findIndex((i) => i.id === over.id);
    const items = arrayMove(category.items, oldIndex, newIndex);

    // Optimistic: the list settles instantly, the request follows.
    setCategories((prev) =>
      prev.map((c) => (c.id === categoryId ? { ...c, items } : c)),
    );

    try {
      await api.patch(`/businesses/${current.id}/items/reorder`, {
        categoryId,
        ids: items.map((i) => i.id),
      });
    } catch {
      setError("That reorder didn't save. Reloading.");
      await load();
    }
  }

  async function toggleCategoryVisible(category: Category) {
    if (!current) return;
    setCategories((prev) =>
      prev.map((c) => (c.id === category.id ? { ...c, isVisible: !c.isVisible } : c)),
    );
    await write(
      category.isVisible ? "hide that section" : "show that section",
      async () => {
        await api.patch(`/businesses/${current.id}/categories/${category.id}`, {
          isVisible: !category.isVisible,
        });
      },
    );
  }

  async function deleteCategory(category: Category) {
    if (!current) return;
    const ok = await confirm({
      title: `Delete "${category.name}"?`,
      body: "The section disappears from your menu straight away.",
      confirmLabel: "Delete section",
    });
    if (!ok) return;
    await write("delete that section", async () => {
      await api.del(`/businesses/${current.id}/categories/${category.id}`);
      await load();
    });
  }

  return (
    <div className="xl:grid xl:h-full xl:overflow-hidden xl:grid-cols-[minmax(0,1fr)_380px]">
      <div className="flex min-h-0 flex-col xl:h-full xl:overflow-hidden">
        <header className="shrink-0 border-b border-line bg-paper px-5 pb-4 pt-7 sm:px-6 lg:px-10 lg:pt-8">
          <div className="mx-auto flex w-full max-w-2xl items-start justify-between gap-4">
            <div className="min-w-0">
              <h1 className="text-[26px] font-semibold leading-tight tracking-tight sm:text-[30px]">
                Menu
              </h1>
              <p className="mt-1 text-[14.5px] text-muted">
                Changes go live as soon as you save.
              </p>
            </div>
            {/* Below `xl` there is no room for the rail beside the builder, so
                the preview moves behind a button. */}
            <div className="flex shrink-0 flex-wrap justify-end gap-2">
              <div className="xl:hidden">
                <PreviewButton menu={previewMenu} />
              </div>
              {categories[0] && (
                <Button variant="primary" onClick={() => addDish(categories[0]!.id)}>
                  + Add a dish
                </Button>
              )}
            </div>
          </div>
        </header>

        <div className="flex min-h-0 flex-1 flex-col px-5 pt-5 sm:px-6 lg:px-10">
          <div className="mx-auto flex min-h-0 w-full max-w-2xl flex-1 flex-col">
            {error && (
              <div className="mb-4 shrink-0">
                <Banner>{error}</Banner>
              </div>
            )}

            {loading ? (
              <p className="text-[14px] text-faint">Loading…</p>
            ) : categories.length === 0 ? (
              <Empty
                title="Start with a section"
                body="Sections group your dishes — Starters, Coffee, Combos. Most menus need three or four."
                action={
                  <form onSubmit={addCategory} className="flex w-full max-w-sm gap-2">
                    <Input
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      placeholder="Coffee"
                      autoFocus
                    />
                    <Button type="submit" variant="primary">
                      Add
                    </Button>
                  </form>
                }
              />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col">
                {/* Search bar pinned above the independently scrolling sections list. */}
                <form
                  role="search"
                  className="mb-4 flex shrink-0 gap-2"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const box = e.currentTarget.querySelector("input");
                    if (searching) box?.blur();
                    else box?.focus();
                  }}
                >
                  <div className="min-w-0 flex-1">
                    <Input
                      type="search"
                      aria-label="Search your dishes"
                      placeholder="Search your dishes"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                    />
                  </div>
                  <Button type="submit" variant="primary">
                    Search
                  </Button>
                </form>

                {/* Sections list scrolls independently inside the menu builder. */}
                <div className="scroll-quiet min-h-0 flex-1 space-y-6 pb-4 xl:overflow-y-auto xl:pr-1">
                  {searching && shown.length === 0 && (
                    <p className="py-8 text-center text-[14px] text-muted">
                      Nothing on your menu matches “{query.trim()}”.
                    </p>
                  )}
                  {shown.map((category) => {
                    const isCollapsed = !searching && !expanded.has(category.id);
                    return (
                    <section key={category.id}>
                      <div className="mb-2.5 flex items-center justify-between gap-3">
                        <button
                          type="button"
                          onClick={() => toggleExpanded(category.id)}
                          aria-expanded={!isCollapsed}
                          aria-label={`${isCollapsed ? "Expand" : "Collapse"} ${category.name}`}
                          className="spring -ml-2 flex min-w-0 flex-1 items-center gap-2 rounded-xl px-2 py-1 text-left hover:bg-hover"
                        >
                          <svg
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2.2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                            className={cx(
                              "spring shrink-0 text-muted",
                              isCollapsed && "-rotate-90",
                            )}
                          >
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                          <h2
                            className={cx(
                              "min-w-0 truncate font-display text-[17px] font-semibold",
                              !category.isVisible && "text-faint line-through",
                            )}
                          >
                            {category.name}
                          </h2>
                          <span className="tnum shrink-0 text-[12.5px] font-medium text-faint">
                            {category.items.length}
                          </span>
                        </button>
                        <div className="flex shrink-0 items-center gap-1">
                          <Button
                            size="sm"
                            aria-label={`Add a dish to ${category.name}`}
                            onClick={() => addDish(category.id)}
                          >
                            Add a dish
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void toggleCategoryVisible(category)}
                          >
                            {category.isVisible ? "Hide" : "Show"}
                          </Button>
                          {category.items.length === 0 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => void deleteCategory(category)}
                            >
                              Delete
                            </Button>
                          )}
                        </div>
                      </div>

                      {!isCollapsed && (
                      <DndContext
                        sensors={sensors}
                        collisionDetection={closestCenter}
                        onDragEnd={(e) => void reorder(category.id, e)}
                      >
                        <SortableContext
                          items={category.items.map((i) => i.id)}
                          strategy={verticalListSortingStrategy}
                        >
                          <ul className="overflow-hidden rounded-2xl border border-line bg-surface">
                            {category.items.map((item) => (
                              <SortableItem
                                key={item.id}
                                item={item}
                                // Part of a list cannot be put in order.
                                fixed={searching}
                                currency={current.currency}
                                onOpen={() => {
                                  setDraft(toDraft(item));
                                  setDraftIsNew(false);
                                  setSheetError(null);
                                }}
                              />
                            ))}
                            {category.items.length === 0 && (
                              <li className="px-4 py-6 text-center text-[13.5px] text-faint">
                                Nothing in this section yet.
                              </li>
                            )}
                          </ul>
                        </SortableContext>
                      </DndContext>
                      )}
                    </section>
                    );
                  })}
                </div>

                <form
                  onSubmit={addCategory}
                  className="flex shrink-0 gap-2 border-t border-line py-4"
                >
                  <Input
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    placeholder="New section"
                    className="max-w-sm"
                  />
                  <Button type="submit">Add section</Button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* The preview is the point of the page: an owner is designing something
          that only ever gets read on a phone. */}
      <PreviewRail
        menu={previewMenu}
        scale={0.78}
        label="What diners see"
        className="hidden border-l border-line bg-surface xl:block"
      />

      {draft && (
        <ItemSheet
          draft={draft}
          categories={categories}
          businessId={current.id}
          isNew={draftIsNew}
          saving={saving}
          error={sheetError}
          onChange={setDraft}
          onSave={() => void saveDraft()}
          onDelete={draftIsNew ? undefined : () => void deleteItem()}
          onClose={() => setDraft(null)}
        />
      )}
    </div>
  );
}

function SortableItem({
  item,
  fixed,
  currency,
  onOpen,
}: {
  item: Item;
  fixed: boolean;
  currency: string;
  onOpen: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.id, disabled: fixed });

  const price = displayPrice({
    ...item,
    variants: item.variants.map((v) => ({ id: v.id, name: v.name, price: v.price })),
    photos: [],
    allergens: [],
    nutrition: null,
  } as never);

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={cx(
        "flex items-center gap-3 border-t border-line px-3 py-2.5 first:border-t-0",
        isDragging && "relative z-10 bg-raised shadow-lift",
      )}
    >
      <button
        {...attributes}
        {...listeners}
        aria-label={`Reorder ${item.name}`}
        hidden={fixed}
        className="spring flex h-9 w-6 shrink-0 cursor-grab [&[hidden]]:hidden items-center justify-center text-faint hover:text-muted active:cursor-grabbing"
      >
        <svg width="10" height="16" viewBox="0 0 10 16" fill="currentColor" aria-hidden="true">
          <circle cx="2" cy="3" r="1.4" /><circle cx="8" cy="3" r="1.4" />
          <circle cx="2" cy="8" r="1.4" /><circle cx="8" cy="8" r="1.4" />
          <circle cx="2" cy="13" r="1.4" /><circle cx="8" cy="13" r="1.4" />
        </svg>
      </button>

      {item.photos[0] ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={`${item.photos[0].storagePath.startsWith("http") ? "" : ""}${item.photos[0].storagePath}`}
          alt=""
          className="hidden"
        />
      ) : null}

      <button onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-3 text-left">
        <span className="min-w-0 flex-1">
          <span
            className={cx(
              "block truncate text-[14.5px] font-medium",
              !item.isAvailable && "text-faint",
            )}
          >
            {item.name}
          </span>
          {!item.isAvailable && (
            <span className="text-[12px] text-faint">Not available today</span>
          )}
        </span>
        <span className="tnum shrink-0 text-[14px] text-muted">
          {price
            ? `${price.from ? "from " : ""}${formatMoney(price.amount, currency)}`
            : "—"}
        </span>
      </button>
    </li>
  );
}

function cleanNutrition(raw: Record<string, string>) {
  const out: Record<string, number | string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!v.trim()) continue;
    out[k] = k === "servingSize" ? v.trim() : Number(v);
  }
  return Object.keys(out).length > 0 ? out : null;
}
