import { newPersonId, normalizeMentionName, PERSON_ID_RE } from "./mentions";

export const PERSON_LIMITS = {
  name: 120,
  email: 254,
  phone: 40,
  designation: 100,
  relation: 80,
  notes: 4000,
} as const;

export interface PersonFields {
  name: string;
  email: string;
  phone: string;
  designation: string;
  relation: string;
  notes: string;
}

export interface PersonNameState {
  value: string;
  opId: string;
  deviceId: string;
  previous: string;
  updatedAt: number;
}

export interface Person extends PersonFields {
  id: string;
  createdAt: number;
  updatedAt: number;
  nameState: PersonNameState;
}

export interface PersonTombstone {
  personId: string;
  name: string;
  deletedAt: number;
  opId: string;
  deviceId: string;
}

export type PersonInput = Partial<PersonFields>;
export type PersonValidation =
  | { ok: true; fields: PersonFields }
  | { ok: false; error: string };

const EMPTY_FIELDS: PersonFields = {
  name: "",
  email: "",
  phone: "",
  designation: "",
  relation: "",
  notes: "",
};
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const SINGLE_LINE_RE = /[\r\n\t]/;

function cleanSingleLine(value: string): string {
  return value.replace(/[\r\n\t]+/g, " ").replace(/\s{2,}/g, " ").trim();
}

function validateString(
  label: string,
  raw: string,
  max: number,
  multiline: boolean,
): { ok: true; value: string } | { ok: false; error: string } {
  const normalized = multiline ? raw.replace(/\r\n?/g, "\n").trim() : cleanSingleLine(raw);
  if (normalized.length > max) return { ok: false, error: `${label} is too long (max ${max})` };
  if (CONTROL_RE.test(normalized)) return { ok: false, error: `${label} contains unsupported characters` };
  if (!multiline && SINGLE_LINE_RE.test(raw)) {
    return { ok: true, value: normalized };
  }
  return { ok: true, value: normalized };
}

/** Validate and normalize profile fields; omitted fields inherit `base`. */
export function validatePersonFields(input: PersonInput, base: PersonFields = EMPTY_FIELDS): PersonValidation {
  const next: PersonFields = { ...base };
  for (const key of Object.keys(EMPTY_FIELDS) as Array<keyof PersonFields>) {
    const raw = input[key];
    if (raw === undefined) continue;
    if (typeof raw !== "string") return { ok: false, error: `${key} must be text` };
    const result = validateString(key, raw, PERSON_LIMITS[key], key === "notes");
    if (!result.ok) return result;
    next[key] = result.value;
  }
  next.name = normalizeMentionName(next.name);
  if (next.name.length === 0) return { ok: false, error: "Name is required" };
  if (next.name.length > PERSON_LIMITS.name) {
    return { ok: false, error: `Name is too long (max ${PERSON_LIMITS.name})` };
  }
  if (next.email.length > 0 && !EMAIL_RE.test(next.email)) {
    return { ok: false, error: "Email address is invalid" };
  }
  if (next.phone.length > 0 && !/[0-9]/.test(next.phone)) {
    return { ok: false, error: "Phone number is invalid" };
  }
  return { ok: true, fields: next };
}

export function newPersonRecord(fields: PersonFields, deviceId: string, now = Date.now()): Person {
  const id = newPersonId();
  if (!PERSON_ID_RE.test(id)) throw new Error("failed to generate person id");
  return {
    id,
    ...fields,
    createdAt: now,
    updatedAt: now,
    nameState: {
      value: fields.name,
      opId: newPersonId().replace(/^p_/, "op_"),
      deviceId,
      previous: "",
      updatedAt: now,
    },
  };
}

export function parseNameState(raw: unknown, fallbackName: string, now: number): PersonNameState {
  if (typeof raw !== "string") {
    return { value: fallbackName, opId: "", deviceId: "", previous: "", updatedAt: now };
  }
  try {
    const data = JSON.parse(raw) as Partial<PersonNameState>;
    if (typeof data.value === "string" && data.value.length > 0) {
      return {
        value: normalizeMentionName(data.value),
        opId: typeof data.opId === "string" ? data.opId : "",
        deviceId: typeof data.deviceId === "string" ? data.deviceId : "",
        previous: typeof data.previous === "string" ? normalizeMentionName(data.previous) : "",
        updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : now,
      };
    }
  } catch {
    // Corrupt name metadata falls back to the stored name field.
  }
  return { value: fallbackName, opId: "", deviceId: "", previous: "", updatedAt: now };
}

export function parseTombstone(raw: unknown, personId: string): PersonTombstone | null {
  if (typeof raw !== "string") return null;
  try {
    const data = JSON.parse(raw) as Partial<PersonTombstone>;
    if (typeof data.name !== "string") return null;
    return {
      personId,
      name: normalizeMentionName(data.name),
      deletedAt: typeof data.deletedAt === "number" ? data.deletedAt : 0,
      opId: typeof data.opId === "string" ? data.opId : "",
      deviceId: typeof data.deviceId === "string" ? data.deviceId : "",
    };
  } catch {
    return null;
  }
}
