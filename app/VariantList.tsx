"use client";

import { useState } from "react";
import { MAX_VARIANTS } from "@/lib/util";

/**
 * Editable list of message variants, submitted as repeated `name` fields (read with FormData.getAll).
 * Controlled, so it keeps what was typed through React's post-submit form reset.
 */
export function VariantList({
  name,
  legend,
  hint,
  values,
  onChange,
  rows = 2,
  placeholder,
}: {
  name: string;
  legend: string;
  hint?: string;
  values: string[];
  onChange: (values: string[]) => void;
  rows?: number;
  placeholder?: string;
}) {
  // Stable keys so deleting a middle variant doesn't shift text between textareas.
  const [items, setItems] = useState(() => (values.length ? values : [""]).map((text, id) => ({ id, text })));
  const newId = () => Math.max(-1, ...items.map((i) => i.id)) + 1;

  const update = (list: { id: number; text: string }[]) => {
    setItems(list);
    onChange(list.map((i) => i.text));
  };

  return (
    <fieldset className="variants">
      <legend>
        {legend} {hint && <span className="hint">{hint}</span>}
      </legend>
      {items.map((item, i) => (
        <div key={item.id} className="variant">
          <textarea
            name={name}
            rows={rows}
            value={item.text}
            placeholder={placeholder}
            aria-label={`${legend}, variante ${i + 1}`}
            onChange={(e) => update(items.map((it) => (it.id === item.id ? { ...it, text: e.target.value } : it)))}
          />
          {items.length > 1 && (
            <button
              type="button"
              className="icon-btn"
              aria-label={`Supprimer la variante ${i + 1}`}
              title="Supprimer cette variante"
              onClick={() => update(items.filter((it) => it.id !== item.id))}
            >
              ✕
            </button>
          )}
        </div>
      ))}
      <div className="row">
        {items.length < MAX_VARIANTS && (
          <button type="button" className="button ghost small" onClick={() => update([...items, { id: newId(), text: "" }])}>
            ➕ Ajouter une variante
          </button>
        )}
        <span className="hint">
          {items.length}/{MAX_VARIANTS}
        </span>
      </div>
      <p className="hint">Les variantes sont envoyées au hasard à chaque déclenchement pour que les messages paraissent plus naturels.</p>
    </fieldset>
  );
}
