// AI innings summary (good-to-have G2): shown when an innings ends.
export function SummaryCard({ summary, onClose }) {
  return (
    <aside className="summary" aria-labelledby="summary-title">
      <h2 id="summary-title">End of innings {summary.innings}: {summary.team}</h2>
      <p>{summary.text}</p>
      <ul>
        {summary.highlights.map((h) => <li key={h}>{h}</li>)}
      </ul>
      <button className="btn btn-small" type="button" onClick={onClose}>Close summary</button>
    </aside>
  );
}
