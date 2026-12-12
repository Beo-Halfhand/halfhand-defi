// "Import from a spreadsheet" on the Set up form: paste rows or choose a .csv
// file. All or nothing (lib/csvImport.ts): the form's list changes only when
// every row passes. Nothing is sent; names stay in this browser.
import { useRef, useState } from "react";

import { COLUMNS_TEXT, importRows, MAX_IMPORT_BYTES, shownErrors, templateCsv } from "../lib/csvImport";
import type { Row } from "../lib/setupRows";
import type { Token } from "../lib/tokens";
import { Notice } from "../ui";

/** `onRefused(true)` while a refused import is on screen: the Set up form holds Create until it's fixed or cleared. */
export function ImportPeople({ rows, token, onImport, onRefused }: { rows: Row[]; token: Token; onImport: (rows: Row[], added: number) => void; onRefused: (refused: boolean) => void }) {
  const [text, setText] = useState("");
  const [errors, setErrors] = useState<string[] | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);

  function run(input: string, from: string) {
    setDone(null);
    const r = importRows(input, token, rows);
    if (!r.ok) {
      setErrors(r.errors);
      onRefused(true);
      return;
    }
    setErrors(null);
    onRefused(false);
    const added = r.rows.length - rows.filter((x) => r.rows.includes(x)).length;
    onImport(r.rows, added);
    setText("");
    setDone(`Added ${added} team member${added === 1 ? "" : "s"} from ${from}. Check them below.`);
  }

  return (
    <details className="details import" data-testid="import">
      <summary>Import from a spreadsheet</summary>
      <p className="field-hint">
        Columns: {COLUMNS_TEXT}.{" "}
        <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(templateCsv())}`} download="payday-team-template.csv">
          Download a template
        </a>
      </p>
      <textarea
        rows={4}
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Paste rows"
        placeholder="Paste rows from your spreadsheet"
        spellCheck={false}
      />
      <div className="import-actions">
        <button type="button" className="btn btn-small" onClick={() => run(text, "the pasted rows")} disabled={!text.trim()}>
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
              setDone(null);
              setErrors(["That file is too big for a team list. Import at most 30 rows."]);
              onRefused(true);
              return;
            }
            run(await f.text(), f.name);
          }}
        />
      </div>
      {errors && (
        <Notice tone="error">
          <strong>Nothing imported.</strong> Fix {errors.length === 1 ? "this" : "these"}, then import again:
          <ul className="import-errors">
            {shownErrors(errors).map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
          <button
            type="button"
            className="btn btn-ghost btn-small"
            onClick={() => {
              setErrors(null);
              onRefused(false);
            }}
          >
            Clear
          </button>
        </Notice>
      )}
      {done && <Notice tone="ok">{done}</Notice>}
    </details>
  );
}
