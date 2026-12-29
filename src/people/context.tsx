import { createContext, useContext } from "react";
import type { PeopleManager } from "./manager";

export interface PeopleUiValue {
  manager: PeopleManager | null;
  onOpenMention: (personId: string, fallbackName: string) => void;
  onOpenPeopleDirectory: (personId?: string, newName?: string) => void;
}

export const PeopleUiContext = createContext<PeopleUiValue | null>(null);

export function usePeopleUi(): PeopleUiValue | null {
  return useContext(PeopleUiContext);
}
