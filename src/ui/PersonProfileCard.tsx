import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { PeopleManager } from "../people/manager";

interface PersonProfileCardProps {
  manager: PeopleManager | null;
  personId: string;
  fallbackName: string;
  onEdit: () => void;
  onClose: () => void;
}

export function PersonProfileCard({
  manager,
  personId,
  fallbackName,
  onEdit,
  onClose,
}: PersonProfileCardProps) {
  const subscribe = useCallback(manager ? manager.subscribe : () => () => {}, [manager]);
  const getRevision = useCallback(manager ? manager.getRevision : () => 0, [manager]);
  useSyncExternalStore(subscribe, getRevision);
  const person = manager?.getPerson(personId) ?? null;
  const closeRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    closeRef.current?.focus();
    return () => {
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="modal person-card" role="dialog" aria-modal="true" aria-label="Person profile">
        <h2>{person?.name ?? fallbackName}</h2>
        {person && (
          <>
            {person.designation && <p className="person-card-role">{person.designation}</p>}
            <dl className="person-card-fields">
              {person.email && (
                <>
                  <dt>Email</dt>
                  <dd>{person.email}</dd>
                </>
              )}
              {person.phone && (
                <>
                  <dt>Phone</dt>
                  <dd>{person.phone}</dd>
                </>
              )}
              {person.relation && (
                <>
                  <dt>Relation</dt>
                  <dd>{person.relation}</dd>
                </>
              )}
              {person.notes && (
                <>
                  <dt>Notes</dt>
                  <dd className="person-card-notes">{person.notes}</dd>
                </>
              )}
            </dl>
          </>
        )}
        <div className="modal-actions">
          {person && (
            <button type="button" className="share-leave" onClick={onEdit}>
              Edit in People
            </button>
          )}
          <button ref={closeRef} type="button" className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
