// "Import from a spreadsheet" on the Set up form: paste rows or choose a .csv
// file. All or nothing (lib/csvImport.ts): the form's list changes only when
// every row passes. Nothing is sent; names stay in this browser.
//
// The paste box's state lives in the Set up form (useImport), so the form can
// see rows that were pasted but not imported and hold Create until they are
// imported or cleared (hand test 12-12: they were dropped without a word).
import { useRef, useState } from "react";

import { COLUMNS_TEXT, importRows, looksLikeRows, MAX_IMPORT_BYTES, pendingRows, shownErrors, templateCsv } from "../lib/csvImport";
import type { Row } from "../lib/setupRows";
import type { Token } from "../lib/tokens";
import { Notice } from "../ui";

const FROM_PASTE = "the pasted rows";

export type Importer = ReturnType<typeof useImport>;

/** The import's state, kept by the Set up form. `refused`: a refused import is on screen. `waiting`: text in the paste box that isn't imported. */
export function useImport({ rows, token, onImport }: { rows: Row[]; token: Token; onImport: (rows: Row[], added: number) => void }) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  function refuse(why: string[]) {
    setDone(null);
    setErrors(why);
    setOpen(true); // the problems are listed inside the fold
  }

  function run(input: string, from: string) {
    setDone(null);
    const r = importRows(input, token, rows);
    if (!r.ok) {
      refuse(r.errors);
      return;
    }
    setErrors(null);
    const added = r.rows.length - rows.filter((x) => r.rows.includes(x)).length;
    onImport(r.rows, added);
    // Only an import from the box empties it: a file leaves rows pasted there waiting (review M1, 12-12).
    if (from === FROM_PASTE) setText("");
    setDone(`Added ${added} team member${added === 1 ? "" : "s"} from ${from}. Check them below.`);
  }

  const refused = errors !== null;
  return {
    text,
    setText,
    errors,
    done,
    open,
    setOpen,
    refuse,
    run,
    /** Import what's in the paste box. */
    importPasted: () => run(text, FROM_PASTE),
    /** Set up without the spreadsheet: empties the box and drops a refusal. */
    clear: () => {
      setText("");
      setErrors(null);
      setDone(null);
    },
    refused,
    waiting: !refused && text.trim() !== "",
    pending: pendingRows(text),
  };
}

/** The line by Create while the paste box holds rows that aren't imported. */
export function PendingImport({ imp, touched }: { imp: Importer; touched: boolean }) {
  if (!imp.waiting) return null;
  const n = imp.pending;
  return (
    <div data-testid="import-pending">
      <Notice tone={touched ? "error" : "warn"}>
        <strong>{n > 0 ? `You pasted ${n} row${n === 1 ? " that isn't" : "s that aren't"} added yet.` : "You pasted text that isn't added yet."}</strong> Create payroll waits
        until you import {n === 1 ? "it" : "them"} or clear the box.
        <div className="import-actions" style={{ marginTop: 8 }}>
          <button type="button" className="btn btn-small" onClick={imp.importPasted}>
            Import {n === 1 ? "it" : "them"}
          </button>
          <button type="button" className="btn btn-ghost btn-small" onClick={imp.clear}>
            Clear
          </button>
        </div>
      </Notice>
    </div>
  );
}

export function ImportPeople({ imp }: { imp: Importer }) {
  const file = useRef<HTMLInputElement>(null);

  return (
    <details className="details import" data-testid="import" open={imp.open} onToggle={(e) => imp.setOpen(e.currentTarget.open)}>
      <summary>Import from a spreadsheet</summary>
      <p className="field-hint">
        Columns: {COLUMNS_TEXT}.{" "}
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv())}`} download="payday-team-template.csv">
          Download a template
        </a>
      </p>
      <textarea
        rows={4}
        value={imp.text}
        onChange={(e) => imp.setText(e.target.value)}
        onPaste={(e) => {
          // Rows pasted into an empty (or fully selected) box import right away;
          // anything else pastes as usual and waits for Import rows.
          const box = e.currentTarget;
          const pasted = e.clipboardData.getData("text/plain");
          const whole = box.selectionStart === 0 && box.selectionEnd === box.value.length;
          if (!whole || !looksLikeRows(pasted)) return;
          e.preventDefault();
          imp.setText(pasted);
          imp.run(pasted, FROM_PASTE);
        }}
        aria-label="Paste rows"
        placeholder="Paste rows from your spreadsheet"
        spellCheck={false}
      />
      <div className="import-actions">
        <button type="button" className="btn btn-small" onClick={imp.importPasted} disabled={!imp.text.trim()}>
          Import rows
        </button>
        <button type="button" className="btn btn-ghost btn-small" onClick={() => file.current?.click()}>
          Choose a .csv file
        </button>
        <input
          ref={file}
          type="file"
          accept=".csv,text/csv,text/plain"
          hidden
          data-testid="import-file"
          onChange={async (e) => {
            const f = e.target.files?.[0];
            e.target.value = ""; // choosing the same file again runs again
            if (!f) return;
            if (f.size > MAX_IMPORT_BYTES) {
              imp.refuse(["That file is too big for a team list. Import at most 30 rows."]);
              return;
            }
            imp.run(await f.text(), f.name);
          }}
        />
      </div>
      {imp.errors && (
        <Notice tone="error">
          <strong>Nothing imported.</strong> Fix {imp.errors.length === 1 ? "this" : "these"}, then import again:
          <ul className="import-errors">
            {shownErrors(imp.errors).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <button type="button" className="btn btn-ghost btn-small" onClick={imp.clear}>
            Clear
          </button>
        </Notice>
      )}
      {imp.done && <Notice tone="ok">{imp.done}</Notice>}
    </details>
  );
}
