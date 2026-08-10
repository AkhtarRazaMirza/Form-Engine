import { AtSign, Hash, KeyRound, TextCursorInput, ToggleLeft, type LucideIcon } from "lucide-react";

/**
 * The five field types the backend actually supports. Declared in
 * packages/database/models/form-field.ts, packages/services/form-field/model.ts
 * and packages/trpc/server/routes/form/model.ts — adding an entry here without
 * adding it there will fail at the API boundary.
 */
export const FIELD_TYPES = ["TEXT", "NUMBER", "EMAIL", "YES_NO", "PASSWORD"] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

export interface FieldTypeMeta {
  type: FieldType;
  label: string;
  /** Shown in the palette so the tool's purpose is legible at a glance. */
  hint: string;
  icon: LucideIcon;
  /** `input[type]` used by the public form. */
  inputType: "text" | "number" | "email" | "password";
  defaultLabel: string;
}

export const FIELD_TYPE_META: Record<FieldType, FieldTypeMeta> = {
  TEXT: {
    type: "TEXT",
    label: "Short text",
    hint: "Names, titles, free response",
    icon: TextCursorInput,
    inputType: "text",
    defaultLabel: "Short text",
  },
  NUMBER: {
    type: "NUMBER",
    label: "Number",
    hint: "Quantities and amounts",
    icon: Hash,
    inputType: "number",
    defaultLabel: "Number",
  },
  EMAIL: {
    type: "EMAIL",
    label: "Email",
    hint: "Validated email address",
    icon: AtSign,
    inputType: "email",
    defaultLabel: "Email address",
  },
  YES_NO: {
    type: "YES_NO",
    label: "Yes / No",
    hint: "A single binary choice",
    icon: ToggleLeft,
    inputType: "text",
    defaultLabel: "Yes or no",
  },
  PASSWORD: {
    type: "PASSWORD",
    label: "Password",
    hint: "Masked secret value",
    icon: KeyRound,
    inputType: "password",
    defaultLabel: "Password",
  },
};

export const FIELD_TYPE_LIST: FieldTypeMeta[] = FIELD_TYPES.map((type) => FIELD_TYPE_META[type]);

export function fieldTypeMeta(type: string): FieldTypeMeta {
  return FIELD_TYPE_META[type as FieldType] ?? FIELD_TYPE_META.TEXT;
}

/**
 * YES_NO answers are stored as these exact lowercase strings. The backend
 * defines no convention, so the original renderer is the contract — changing
 * these orphans every response already collected.
 */
export const YES_VALUE = "yes";
export const NO_VALUE = "no";

/** Field ordering. `index` is numeric and arrives as a string, so subtracting
 *  the raw values yields NaN. */
export function byFieldIndex<T extends { index: string }>(a: T, b: T): number {
  return parseFloat(a.index) - parseFloat(b.index);
}
