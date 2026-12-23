// Full scorecard. Updated on every ball by the scoring engine (lib/matchState.js).
export function Scorecard({ match, fromCache }) {
  const card = match?.scorecard;
  if (!card) return <p className="muted">Loading the scorecard…</p>;
  return (
    <div className="scorecard">
      {fromCache && <p className="note">Saved copy{match.cachedAt ? ` from ${new Date(match.cachedAt).toLocaleTimeString()}` : ''}. It updates when you are back online.</p>}
      {card.result && <p className="result">{card.result}</p>}
      {card.innings.map((inn) => (
        <section key={inn.number} className="innings" aria-labelledby={`inn-${inn.number}`}>
          <h3 id={`inn-${inn.number}`}>
            {inn.battingTeam} <span className="inn-total">{inn.runs}/{inn.wickets}</span> <span className="muted">({inn.overs} ov{inn.target ? `, target ${inn.target}` : ''})</span>
          </h3>
          <div className="table-wrap" tabIndex={0} aria-label={`${inn.battingTeam} batting`}>
            <table>
              <caption className="sr-only">{inn.battingTeam} batting</caption>
              <thead>
                <tr><th scope="col">Batter</th><th scope="col">R</th><th scope="col">B</th><th scope="col">4s</th><th scope="col">6s</th><th scope="col">SR</th></tr>
              </thead>
              <tbody>
                {inn.batting.map((b) => (
                  <tr key={b.name} className={b.onStrike ? 'strike' : ''}>
                    <th scope="row">
                      {b.name}{b.onStrike ? ' *' : ''}
                      <span className="how">{b.howOut}</span>
                    </th>
                    <td><b>{b.runs}</b></td><td>{b.balls}</td><td>{b.fours}</td><td>{b.sixes}</td><td>{b.strikeRate.toFixed(1)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="extras">
            Extras {inn.extras.total} (wd {inn.extras.wide}, nb {inn.extras.noball}, b {inn.extras.bye}, lb {inn.extras.legbye})
          </p>
          <div className="table-wrap" tabIndex={0} aria-label={`${inn.bowlingTeam} bowling`}>
            <table>
              <caption className="sr-only">{inn.bowlingTeam} bowling</caption>
              <thead>
                <tr><th scope="col">Bowler</th><th scope="col">O</th><th scope="col">R</th><th scope="col">W</th><th scope="col">Econ</th></tr>
              </thead>
              <tbody>
                {inn.bowling.map((b) => (
                  <tr key={b.name}>
                    <th scope="row">{b.name}</th><td>{b.overs}</td><td>{b.runs}</td><td><b>{b.wickets}</b></td><td>{b.economy.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {inn.fallOfWickets.length > 0 && (
            <p className="fow">
              Fall of wickets: {inn.fallOfWickets.map((f) => `${f.wicket}-${f.runs} (${f.batter}, ${f.overs})`).join(', ')}
            </p>
          )}
        </section>
      ))}
    </div>
  );
}
