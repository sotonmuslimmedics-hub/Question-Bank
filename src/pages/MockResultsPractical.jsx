import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { imageUrl } from '../lib/images'
import { checkAnswer } from '../lib/answers'
import { barColour, fmtClock, fmtDuration } from '../lib/mock'
import { Notice, Pill, card, btnDark, btnPrimary, btnGhost } from '../components/ui'

// A finished practical (photo-station) sitting. Two stages on one page:
//  1. Marking: the model answers are revealed and the student marks each part themselves. Their typed answer is compared with
//     the accepted answers to pre-fill a suggestion (same matching as the practice quiz), which they can overrule either way.
//  2. Results: self-marked score, subject breakdown and a review. Marks can be changed later with "Change my marks".
// The score is the student's own marking, and is labelled that way.
export default function MockResultsPractical({ res, attemptId, onUpdated }) {
  const [editing, setEditing] = useState(false)
  const [filter, setFilter] = useState('all')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const marking = res.needs_marking || editing

  // part id -> true | false. Saved marks win; otherwise suggest from what they typed.
  const [marks, setMarks] = useState(() => {
    const m = {}
    for (const q of res.questions) for (const p of q.parts) m[p.id] = p.self_mark ?? checkAnswer(p.answer_text, p.accepted_answers)
    return m
  })

  const stations = useMemo(
    () => res.questions.map((q, i) => ({
      ...q,
      number: i + 1,
      blank: q.parts.every((p) => !(p.answer_text || '').trim()),
      anyWrong: q.parts.some((p) => !p.self_mark),
    })),
    [res],
  )
  const counts = {
    all: stations.length,
    wrong: stations.filter((q) => q.anyWrong).length,
    blank: stations.filter((q) => q.blank).length,
    flagged: stations.filter((q) => q.flagged).length,
  }
  const partCount = res.questions.reduce((t, q) => t + q.parts.length, 0)
  const ticked = Object.values(marks).filter(Boolean).length

  async function save() {
    setBusy(true)
    setError('')
    const payload = Object.entries(marks).map(([p, c]) => ({ p, c }))
    const { data, error: err } = await supabase.rpc('mock_self_mark', { p_attempt: attemptId, p_marks: payload })
    setBusy(false)
    if (err) return setError(err.message)
    onUpdated(data)
    setEditing(false)
    window.scrollTo({ top: 0 })
  }

  const subjects = [...res.by_subject].map((s) => ({ ...s, pct: s.total ? Math.round((100 * s.correct) / s.total) : 0 })).sort((x, y) => x.pct - y.pct)
  const shown = marking ? stations : stations.filter((q) => filter === 'all' || (filter === 'wrong' && q.anyWrong) || (filter === 'blank' && q.blank) || (filter === 'flagged' && q.flagged))

  return (
    <div className={`mx-auto max-w-2xl ${marking ? 'pb-28' : 'pb-8'}`}>
      <div className="mb-1 text-sm text-stone-400">
        <Link to="/mocks" className="hover:text-stone-600">← Mock exams</Link>
      </div>
      <h1 className="text-2xl font-bold tracking-tight">{res.paper.title}</h1>
      <p className="text-sm text-stone-500">Attempt {res.attempt_no} · {fmtClock(res.seconds_used)} used of {fmtDuration(res.paper.duration_minutes)}</p>

      <Notice tone="error" onClose={() => setError('')}>{error}</Notice>

      {marking ? (
        <div className={`${card} mt-4`}>
          <h2 className="text-lg font-bold">{res.needs_marking ? 'Mark your own paper' : 'Change your marks'}</h2>
          <p className="mt-1 text-sm text-stone-600">
            Your answers are locked in. Below is each station with the model answer. Mark each part <b>Correct</b> or <b>Incorrect</b>. We have pre-filled a suggestion by comparing what you typed with the accepted answers, but you are the examiner: change it if you were right with different wording, or if the match was a fluke. Be strict, as an examiner would be.
          </p>
        </div>
      ) : (
        <div className={`${card} mt-4 text-center`}>
          <div className="text-5xl font-bold tabular-nums text-brand-700">{res.pct}%</div>
          <div className="mt-1 text-sm text-stone-500">{res.score} of {res.total} parts correct{counts.blank > 0 && <> · {counts.blank} station{counts.blank === 1 ? '' : 's'} left blank</>}</div>
          <div className="mt-1 text-xs text-stone-400">Self-marked</div>
          {res.cohort && (
            <p className="mt-3 text-sm text-stone-600">
              You scored higher than <b>{res.cohort.percentile}%</b> of students’ first attempts. The average was <b>{res.cohort.average_pct}%</b> ({res.cohort.students} students; practical papers are self-marked, so treat this as a guide).
            </p>
          )}
          <button type="button" className={`${btnGhost} mt-3`} onClick={() => setEditing(true)}>Change my marks</button>
        </div>
      )}

      {!marking && subjects.length > 1 && (
        <div className={`${card} mt-4`}>
          <h2 className="mb-2 text-sm font-semibold text-stone-700">By subject, weakest first</h2>
          <ul className="space-y-2.5">
            {subjects.map((s) => (
              <li key={s.subject}>
                <div className="flex items-baseline justify-between text-sm">
                  <span className="font-medium">{s.subject}</span>
                  <span className="tabular-nums text-stone-500">{s.correct}/{s.total} · {s.pct}%</span>
                </div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-stone-100">
                  <div className={`h-full ${barColour(s.pct)}`} style={{ width: `${s.pct}%` }} />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {!marking && (
        <div className="mt-5 flex flex-wrap items-center gap-2">
          <h2 className="mr-1 text-sm font-semibold text-stone-700">Review</h2>
          {[['all', 'All'], ['wrong', 'Not full marks'], ['blank', 'Blank'], ['flagged', 'Flagged']].map(([k, label]) => (
            <button
              key={k}
              type="button"
              onClick={() => setFilter(k)}
              className={`rounded-full border px-3 py-1 text-xs font-medium ${filter === k ? 'border-stone-900 bg-stone-900 text-white' : 'border-stone-300 bg-white text-stone-600'}`}
            >
              {label} ({counts[k]})
            </button>
          ))}
        </div>
      )}

      <div className="mt-3 space-y-3">
        {shown.length === 0 && <p className="rounded-2xl border border-dashed border-stone-300 px-4 py-6 text-center text-sm text-stone-400">Nothing here.</p>}
        {shown.map((q) => (
          <div key={q.id} className={card}>
            <div className="mb-2 flex flex-wrap items-center gap-2 text-xs text-stone-500">
              <span className="font-bold text-stone-700">Station {q.number}</span>
              {q.subject && <Pill>{q.subject}</Pill>}
              {q.blank && <Pill tone="amber">Left blank</Pill>}
              {q.flagged && <Pill tone="amber">⚑ Flagged</Pill>}
            </div>
            {q.stem && <p className="whitespace-pre-line text-[15px] leading-relaxed">{q.stem}</p>}
            {q.image_path && <img src={imageUrl(q.image_path)} alt={`Station ${q.number}`} className="mx-auto mt-3 max-h-80 w-auto max-w-full rounded-xl" />}

            <div className="mt-3 space-y-2.5">
              {q.parts.map((p, i) => {
                const good = marking ? marks[p.id] : p.self_mark
                const typedText = (p.answer_text || '').trim()
                return (
                  <div key={p.id} className={`rounded-xl border p-3 text-sm ${good ? 'border-emerald-400 bg-emerald-50' : 'border-red-300 bg-red-50'}`}>
                    <div className="font-semibold"><span className="mr-2 text-stone-400">{i + 1}.</span>{p.prompt}</div>
                    <div className="mt-1.5 text-stone-700">
                      <span className="text-xs font-bold uppercase tracking-wide text-stone-400">You wrote </span>
                      {typedText ? typedText : <span className="italic text-stone-400">nothing</span>}
                    </div>
                    <div className="mt-1 text-stone-700">
                      <span className="text-xs font-bold uppercase tracking-wide text-stone-400">Model answer </span>
                      {p.accepted_answers[0]}
                      {p.accepted_answers.length > 1 && <span className="text-stone-500"> (also accepted: {p.accepted_answers.slice(1).join('; ')})</span>}
                    </div>
                    {p.explanation && <p className="mt-1.5 whitespace-pre-line text-stone-600">{p.explanation}</p>}
                    {marking ? (
                      <div className="mt-2.5 inline-flex overflow-hidden rounded-lg border border-stone-300 bg-white text-xs font-semibold" role="group" aria-label={`Mark part ${i + 1}`}>
                        <button type="button" aria-pressed={!!marks[p.id]} onClick={() => setMarks((m) => ({ ...m, [p.id]: true }))} className={`px-3.5 py-2 ${marks[p.id] ? 'bg-emerald-600 text-white' : 'text-stone-600'}`}>✓ Correct</button>
                        <button type="button" aria-pressed={!marks[p.id]} onClick={() => setMarks((m) => ({ ...m, [p.id]: false }))} className={`border-l border-stone-300 px-3.5 py-2 ${!marks[p.id] ? 'bg-red-500 text-white' : 'text-stone-600'}`}>✗ Incorrect</button>
                      </div>
                    ) : (
                      <div className={`mt-2 text-xs font-bold ${good ? 'text-emerald-700' : 'text-red-700'}`}>{good ? '✓ Marked correct' : '✗ Marked incorrect'}</div>
                    )}
                  </div>
                )
              })}
            </div>

            {(q.explanation || q.explanation_image_path) && (
              <div className="mt-3 rounded-xl bg-stone-50 p-3 text-sm leading-relaxed">
                <div className="mb-1 text-xs font-bold uppercase tracking-wide text-stone-400">Notes</div>
                <p className="whitespace-pre-line">{q.explanation}</p>
                {q.explanation_image_path && <img src={imageUrl(q.explanation_image_path)} alt="Explanation" className="mx-auto mt-3 max-h-[28rem] w-auto max-w-full rounded-xl border border-stone-200" />}
              </div>
            )}
          </div>
        ))}
      </div>

      {marking ? (
        <div className="fixed inset-x-0 bottom-[var(--nav-h,0px)] z-20 border-t border-stone-200 bg-white px-4 py-3">
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
            <div className="text-sm"><b className="tabular-nums">{ticked}</b> of {partCount} marked correct</div>
            <div className="flex gap-2">
              {editing && <button type="button" className={btnGhost} disabled={busy} onClick={() => setEditing(false)}>Cancel</button>}
              <button type="button" className={btnPrimary} disabled={busy} onClick={save}>{busy ? 'Saving…' : res.needs_marking ? 'Finish marking' : 'Save marks'}</button>
            </div>
          </div>
        </div>
      ) : (
        <div className="mt-6 text-center">
          <Link to="/mocks" className={btnDark}>Back to mock exams</Link>
        </div>
      )}
    </div>
  )
}
