import React, { useCallback, useEffect, useMemo, useState } from "react";
import { fetchJson } from "../utils/invoiceHelpers";

const CORRIGO_CATEGORY_ORDER = ["Labor", "Miscellaneous", "Services", "Materials"];
const TJX_CATEGORY_ORDER = ["Labor", "Travel", "Freight", "Other", "Material"];

function sortEntries(entries) {
  return [...entries].sort((a, b) => b.seen_count - a.seen_count || a.description.localeCompare(b.description));
}

export default function CategoryLibraryTab({ project = "corrigo" }) {
  const categoryOrder = project === "tjx" ? TJX_CATEGORY_ORDER : CORRIGO_CATEGORY_ORDER;
  const [library, setLibrary] = useState({ categories: [], entries: [] });
  const [category, setCategory] = useState("");
  const [query, setQuery] = useState("");
  const [message, setMessage] = useState("");

  const loadLibrary = useCallback(async () => {
    try {
      setLibrary(await fetchJson("/api/library"));
      setMessage("");
    } catch (err) {
      setMessage(err.message);
    }
  }, [project]);

  useEffect(() => { loadLibrary(); }, [loadLibrary]);

  const categories = library.categories || [];
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => {
    return (library.entries || []).filter((entry) => {
      if (category && entry.category !== category) return false;
      if (!needle) return true;
      return `${entry.category} ${entry.description}`.toLowerCase().includes(needle);
    });
  }, [library.entries, category, needle]);

  const groups = categoryOrder
    .map((name) => ({
      name,
      entries: sortEntries(filtered.filter((entry) => entry.category === name)),
    }))
    .filter((group) => group.entries.length);

  return (
    <main className="library-view">
      <div className="shell-toolbar">
        <div>
          <p className="page-kicker">Reference</p>
          <h2 className="page-title">Category library</h2>
          <p className="page-lead">
            {project === "tjx"
              ? "Line descriptions grouped by TJX category. Search a part name to see where it belongs."
              : "Line descriptions grouped by Corrigo category. Search a part name to see where it belongs."}
          </p>
        </div>
        <button type="button" className="shell-btn" onClick={loadLibrary}>Refresh</button>
      </div>

      {message && <div className="banner" role="alert">{message}</div>}

      <div className="library-controls">
        <input
          type="search"
          className="library-search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search description"
          aria-label="Search description"
        />
        <div className="library-filters">
          <button
            type="button"
            className={!category ? "selected" : ""}
            onClick={() => setCategory("")}
          >
            All
          </button>
          {categories.filter((item) => item.category !== "Repair Category").map((item) => (
            <button
              key={item.category}
              type="button"
              className={category === item.category ? "selected" : ""}
              onClick={() => setCategory((current) => (current === item.category ? "" : item.category))}
            >
              {item.category}
              <span>{item.descriptions}</span>
            </button>
          ))}
        </div>
      </div>

      {groups.length ? groups.map((group) => (
        <section key={group.name} className="shell-card library-group">
          <div className="library-group-head">
            <h3>{group.name}</h3>
            <span>{group.entries.length} description{group.entries.length === 1 ? "" : "s"}</span>
          </div>
          <ul className="library-list">
            {group.entries.map((entry) => (
              <li key={`${entry.category}-${entry.description}`}>
                <span className="library-desc">{entry.description}</span>
                <span className="library-count">{entry.seen_count}×</span>
              </li>
            ))}
          </ul>
        </section>
      )) : (
        <section className="shell-card">
          <p className="library-empty">No matching descriptions.</p>
        </section>
      )}
    </main>
  );
}
