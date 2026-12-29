interface TaskCheckboxProps {
  checked: boolean;
  onToggle: () => void;
  label?: string;
  readOnly?: boolean;
}

export function TaskCheckbox({ checked, onToggle, label, readOnly = false }: TaskCheckboxProps) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label ?? (checked ? "Mark task incomplete" : "Mark task complete")}
      aria-disabled={readOnly ? "true" : undefined}
      className={`task-checkbox${checked ? " checked" : ""}`}
      onMouseDown={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
      onClick={(e) => {
        e.stopPropagation();
        if (!readOnly) onToggle();
      }}
    >
      <svg viewBox="0 0 14 14" aria-hidden="true">
        <path d="M3 7.4 5.8 10 11 4.2" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </button>
  );
}
