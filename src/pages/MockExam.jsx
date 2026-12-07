import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import { imageUrl } from '../lib/images'
import { LETTERS, outlineBtn, fmtClock } from '../lib/mock'
import { Modal, Notice, btnDark, btnPrimary, btnGhost, inputCls } from '../components/ui'

// The timed exam screen.
//  * The deadline lives on the server. This page only displays a countdown against the server's clock,
//    so refreshing, closing the tab or changing device never resets or extends the time.
//  * Answers are saved as you go (batched, retried if the connection drops) and marked by the database
//    on submit. The correct answers are never sent to this page.
//  * Two kinds of paper share this screen: multiple-choice (pick an option, marked by the database on submit) and
//    practical (photo stations: type an answer for each part; after submitting the student marks their own, see MockResults).
export default function MockExam() {
  const { attemptId } = useParams()
  const nav = useNavigate()
  const [exam, setExam] = useState(null)
  const [answers, setAnswers] = useState({}) // question id -> { s: option index | null, f: flagged }
  const [typed, setTyped] = useState({}) // practical papers: part id -> typed answer
  const [index, setIndex] = useState(0)
  const [left, setLeft] = useState(null) // seconds remaining
  const [saveState, setSaveState] = useState('saved') // saved | saving | retry
  const [error, setError] = useState('')
  const [showNav, setShowNav] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [advancing, setAdvancing] = useState(false) // per-station: fetching the next station after the time ran out

  const practical = exam?.paper?.paper_type === 'practical'
  // Per-station timing (circuit style): every station gets the same time. The server decides which station is current from its
  // own clock; this page only follows it, and can't go back or skip ahead.
  const perStation = practical && !!exam?.station_seconds
  const startedRef = useRef(0) // server time the sitting began, ms since epoch
  const stationRef = useRef(0) // station index this page is showing

  const offsetRef = useRef(0) // server clock minus this device's clock, in ms
  const deadlineRef = useRef(0) // server time of the deadline, ms since epoch
  const answersRef = useRef({})
  const typedRef = useRef({})
  const pending = useRef(new Map()) // key -> latest unsaved item: { q, s, f } | { q, f } (station flag) | { p, t } (typed part answer)
  const flushing = useRef(null)
  const debounce = useRef(null)
  const submittedRef = useRef(false)

  // ---- load ---------------------------------------------------------------
  useEffect(() => {
    let cancelled = false
    supabase.rpc('mock_get', { p_attempt: attemptId }).then(({ data, error: err }) => {
      if (cancelled) return
      if (err) return setError(err.message)
      if (data.submitted) return nav(`/mocks/${attemptId}/results`, { replace: true })
      offsetRef.current = Date.parse(data.server_now) - Date.now()
      deadlineRef.current = Date.parse(data.deadline_at)
      startedRef.current = Date.parse(data.started_at)
      stationRef.current = data.station_index ?? 0
      if (data.station_seconds) setIndex(data.station_index)
      const saved = Object.fromEntries(Object.entries(data.answers || {}).map(([q, a]) => [q, { s: a.selected, f: a.flagged }]))
      answersRef.current = saved
      setAnswers(saved)
      typedRef.current = data.part_answers || {}
      setTyped(typedRef.current)
      setExam(data)
      setLeft((deadlineRef.current - (Date.now() + offsetRef.current)) / 1000)
    })
    return () => { cancelled = true }
  }, [attemptId, nav])

  // ---- saving -------------------------------------------------------------
  const flush = useCallback(() => {
    if (flushing.current) return flushing.current
    flushing.current = (async () => {
      while (pending.current.size) {
        const batch = [...pending.current.entries()]
        setSaveState('saving')
        const { error: err } = await supabase.rpc('mock_save', { p_attempt: attemptId, p_answers: batch.map(([, item]) => item) })
        if (err) {
          if (/finished|Time is up/i.test(err.message)) {
            pending.current.clear() // too late to save; submit/auto-submit will take what is already stored
            setSaveState('saved')
          } else setSaveState('retry')
          return
        }
        // forget only what has not changed again while the request was in flight
        for (const [key, item] of batch) if (pending.current.get(key) === item) pending.current.delete(key)
      }
      setSaveState('saved')
    })().finally(() => { flushing.current = null })
    return flushing.current
  }, [attemptId])

  // retry unsaved answers every few seconds (e.g. after the phone loses signal)
  useEffect(() => {
    const t = setInterval(() => { if (pending.current.size) flush() }, 4000)
    return () => clearInterval(t)
  }, [flush])

  function setAnswer(qid, patch) {
    const cur = answersRef.current[qid] || { s: null, f: false }
    const next = { ...cur, ...patch }
    answersRef.current = { ...answersRef.current, [qid]: next }
    setAnswers(answersRef.current)
    pending.current.set(qid, practical ? { q: qid, f: next.f } : { q: qid, s: next.s, f: next.f })
    setSaveState('saving')
    clearTimeout(debounce.current)
    debounce.current = setTimeout(flush, 300)
  }

  function setTypedAnswer(partId, text) {
    typedRef.current = { ...typedRef.current, [partId]: text }
    setTyped(typedRef.current)
    pending.current.set(`p:${partId}`, { p: partId, t: text })
    setSaveState('saving')
    clearTimeout(debounce.current)
    debounce.current = setTimeout(flush, 600)
  }

  // ---- submit -------------------------------------------------------------
  const submit = useCallback(async () => {
    if (submittedRef.current) return
    submittedRef.current = true
    setSubmitting(true)
    setError('')
    clearTimeout(debounce.current)
    for (let i = 0; i < 3 && pending.current.size; i++) {
      await flush()
      if (pending.current.size) await new Promise((r) => setTimeout(r, 800))
    }
    const { error: err } = await supabase.rpc('mock_submit', { p_attempt: attemptId })
    if (err) {
      submittedRef.current = false
      setSubmitting(false)
      setConfirming(false)
      return setError(`${err.message} Your answers are saved. Check your connection and press Submit again.`)
    }
    nav(`/mocks/${attemptId}/results`, { replace: true })
  }, [attemptId, flush, nav])

  // ---- moving to the next station (per-station timing) -----------------------
  const goTo = useCallback(async (idx) => {
    const prev = stationRef.current
    stationRef.current = idx
    setAdvancing(true)
    await flush() // get the last keystrokes of the station that just ended saved
    const { data, error: err } = await supabase.rpc('mock_get', { p_attempt: attemptId })
    setAdvancing(false)
    if (err || !data) { stationRef.current = prev; return } // try again on the next tick
    if (data.submitted) return nav(`/mocks/${attemptId}/results`, { replace: true })
    stationRef.current = data.station_index
    setExam(data)
    setIndex(data.station_index)
  }, [attemptId, flush, nav])

  // ---- countdown ----------------------------------------------------------
  useEffect(() => {
    if (!exam) return
    const tick = () => {
      const now = Date.now() + offsetRef.current
      if (exam.station_seconds) {
        const sec = exam.station_seconds
        const el = (now - startedRef.current) / 1000
        if (el >= exam.station_count * sec) { setLeft(0); submit(); return } // last station's time is up
        const idx = Math.floor(el / sec)
        setLeft((idx + 1) * sec - el)
        if (idx > stationRef.current && !submittedRef.current) goTo(idx)
        return
      }
      const s = (deadlineRef.current - now) / 1000
      setLeft(s)
      if (s <= 0) submit() // time is up: submit for them
    }
    tick()
    const t = setInterval(tick, 1000)
    const onVisible = () => { if (document.visibilityState === 'visible') tick() } // background tabs throttle timers
    document.addEventListener('visibilitychange', onVisible)
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVisible) }
  }, [exam, submit, goTo])

  // ---- keyboard: A–E to choose, arrows to move ------------------------------
  const n = perStation ? exam.station_count : exam?.questions.length || 0
  useEffect(() => {
    if (!exam || practical || showNav || confirming || submitting) return // practical: keys go into the answer boxes
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'ArrowRight') setIndex((i) => Math.min(n - 1, i + 1))
      else if (e.key === 'ArrowLeft') setIndex((i) => Math.max(0, i - 1))
      else {
        const k = LETTERS.indexOf(e.key.toUpperCase())
        const q = exam.questions[index]
        if (k >= 0 && e.key.length === 1 && k < (q.options?.length || 0)) setAnswer(q.id, { s: k })
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [exam, practical, index, showNav, confirming, submitting, n])

  if (error && !exam) {
    return (
      <div className="mx-auto max-w-2xl">
        <Notice tone="error">{error}</Notice>
        <Link to="/mocks" className="text-sm font-medium text-brand-600 underline">← Back to mock exams</Link>
      </div>
    )
  }
  if (!exam) return <p className="p-8 text-center text-sm text-stone-400">Loading…</p>

  const q = exam.questions[index]
  const a = answers[q.id] || { s: null, f: false }
  // a station counts as attempted once any of its parts has some text
  const isDone = (x) => (practical ? x.parts.some((p) => (typed[p.id] || '').trim()) : answers[x.id]?.s != null)
  const answeredCount = exam.questions.filter(isDone).length
  const partsTotal = practical ? exam.questions.reduce((t, x) => t + x.parts.length, 0) : 0
  const partsFilled = practical ? exam.questions.reduce((t, x) => t + x.parts.filter((p) => (typed[p.id] || '').trim()).length, 0) : 0
  const flaggedCount = exam.questions.filter((x) => answers[x.id]?.f).length
  const urgent = left !== null && left < (perStation ? 10 : 60)
  const warn = left !== null && left < (perStation ? 30 : 600)
  const last = index === n - 1

  return (
    <div className="mx-auto max-w-2xl pb-28">
      {/* timer strip, stays under the site header while scrolling */}
      <div className="sticky top-[3.3rem] z-20 -mx-4 mb-4 border-b border-stone-200 bg-paper/95 px-4 py-2 backdrop-blur">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="truncate text-xs font-semibold text-stone-500">{exam.paper.title}</div>
            <div className="text-sm font-bold">{practical ? 'Station' : 'Question'} {index + 1} of {n}{perStation && <span className="ml-2 text-xs font-normal text-stone-500">{fmtClock(exam.station_seconds)} each</span>}</div>
          </div>
          {/* fixed width, so the box never resizes when the save message below it changes */}
          <div className="w-28 shrink-0 text-center">
            <div
              className={`rounded-xl px-3 py-1 text-lg font-bold tabular-nums ${urgent ? 'animate-pulse bg-red-600 text-white' : warn ? 'bg-amber-100 text-amber-800' : 'bg-stone-900 text-white'}`}
              role="timer"
              aria-label="Time remaining"
            >
              {fmtClock(left ?? 0)}
            </div>
            <div className={`mt-0.5 h-4 whitespace-nowrap text-[11px] ${saveState === 'retry' ? 'font-semibold text-red-600' : 'text-stone-400'}`}>
              {saveState === 'saved' && 'Saved ✓'}
              {saveState === 'saving' && 'Saving…'}
              {saveState === 'retry' && 'Retrying…'}
            </div>
          </div>
        </div>
        <div className="mt-2 h-1 overflow-hidden rounded-full bg-stone-200">
          <div className="h-full bg-brand-500 transition-all" style={{ width: `${perStation ? Math.min(100, ((index * exam.station_seconds + exam.station_seconds - (left ?? 0)) / (n * exam.station_seconds)) * 100) : practical ? (partsFilled / Math.max(1, partsTotal)) * 100 : (answeredCount / n) * 100}%` }} />
        </div>
      </div>

      <Notice tone="error" onClose={() => setError('')}>{error}</Notice>

      <div className="rounded-2xl border border-stone-200 bg-white p-5 text-[15px] leading-relaxed shadow-sm">
        <p className="whitespace-pre-line">{q.stem}</p>
        {q.image_path && <img key={q.id} src={imageUrl(q.image_path)} alt={practical ? `Station ${index + 1}` : 'Question'} className={`mx-auto mt-3 w-auto max-w-full rounded-xl ${practical ? 'max-h-[34rem]' : 'max-h-[28rem]'}`} />}
      </div>

      {practical ? (
        <div className="mt-3 space-y-3">
          {q.parts.map((p, i) => (
            <div key={p.id} className="rounded-2xl border border-stone-200 bg-white p-4">
              <label htmlFor={`part-${p.id}`} className="block text-sm font-semibold"><span className="mr-2 text-stone-400">{i + 1}.</span>{p.prompt}</label>
              <input
                id={`part-${p.id}`}
                className={`${inputCls} mt-2`}
                placeholder="Type your answer"
                value={typed[p.id] || ''}
                maxLength={300}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onChange={(e) => setTypedAnswer(p.id, e.target.value)}
              />
            </div>
          ))}
          <p className="px-1 text-xs text-stone-500">
            {perStation
              ? <>The paper moves to the next station by itself when the timer reaches zero. You can’t go back. {last ? 'This is the last station.' : ''} No answers are shown until the end, when you mark yourself.</>
              : 'No answers are shown during the paper. Once you submit you will see the model answers and mark your own.'}
          </p>
        </div>
      ) : (
        <div className="mt-3 space-y-2">
          {(q.options || []).map((opt, i) => {
            const on = a.s === i
            return (
              <button
                key={i}
                type="button"
                onClick={() => setAnswer(q.id, { s: i })}
                aria-pressed={on}
                className={`flex w-full items-center gap-3 rounded-2xl border px-4 py-3.5 text-left text-sm ${on ? 'border-brand-600 bg-brand-50' : 'border-stone-200 bg-white active:bg-stone-50'}`}
              >
                <span className={`grid h-7 w-7 shrink-0 place-items-center rounded-full text-xs font-bold ${on ? 'bg-brand-600 text-white' : 'bg-stone-100 text-stone-500'}`}>{LETTERS[i]}</span>
                <span>{opt}</span>
              </button>
            )
          })}
        </div>
      )}

      {!perStation && <div className="mt-3 flex items-center justify-between text-sm">
        <button
          type="button"
          onClick={() => setAnswer(q.id, { f: !a.f })}
          className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${a.f ? 'border-gold-500 bg-gold-50 text-gold-600' : 'border-stone-300 bg-white text-stone-600'}`}
        >
          {a.f ? '⚑ Flagged for review' : '⚐ Flag for review'}
        </button>
        {!practical && a.s != null && (
          <button type="button" onClick={() => setAnswer(q.id, { s: null })} className="text-xs text-stone-400 underline hover:text-stone-600">
            Clear my answer
          </button>
        )}
      </div>}

      {/* bottom bar sits on top of the phone tab bar, like the practice quiz */}
      <div className="fixed inset-x-0 bottom-[var(--nav-h,0px)] z-20 border-t border-stone-200 bg-white px-4 py-3">
        {perStation ? (
          <div className="mx-auto flex max-w-2xl items-center justify-between gap-3">
            <span className="text-sm text-stone-500">{last ? 'Last station' : 'Moves on automatically'}</span>
            {last && <button type="button" onClick={() => setConfirming(true)} className={`${btnPrimary} shrink-0`}>Finish paper</button>}
          </div>
        ) : (
        <div className="mx-auto flex max-w-2xl items-stretch justify-between gap-2">
          <button type="button" disabled={index === 0} onClick={() => setIndex(index - 1)} className={`${outlineBtn} shrink-0`}>← Back</button>
          <button type="button" onClick={() => setShowNav(true)} className={`${outlineBtn} flex-1 sm:flex-none`}>
            ☰ {answeredCount}/{n}{flaggedCount > 0 && <span className="ml-1.5 text-gold-600">⚑{flaggedCount}</span>}
          </button>
          {last ? (
            <button type="button" onClick={() => setConfirming(true)} className={`${btnPrimary} shrink-0`}>Review & submit</button>
          ) : (
            <button type="button" onClick={() => setIndex(index + 1)} className={`${btnDark} shrink-0`}>Next →</button>
          )}
        </div>
        )}
      </div>

      {showNav && (
        <Modal title={practical ? 'All stations' : 'All questions'} onClose={() => setShowNav(false)}>
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
            {exam.questions.map((x, i) => {
              const ans = answers[x.id]
              const done = isDone(x)
              return (
                <button
                  key={x.id}
                  type="button"
                  onClick={() => { setIndex(i); setShowNav(false) }}
                  className={`relative h-10 rounded-lg border text-sm font-semibold ${done ? 'border-brand-600 bg-brand-600 text-white' : 'border-stone-300 bg-white text-stone-700'} ${i === index ? 'ring-2 ring-gold-500 ring-offset-1' : ''}`}
                  aria-label={`${practical ? 'Station' : 'Question'} ${i + 1}${done ? ', answered' : ', not answered'}${ans?.f ? ', flagged' : ''}`}
                >
                  {i + 1}
                  {ans?.f && <span className="absolute -right-1 -top-1 text-[11px] text-gold-600">⚑</span>}
                </button>
              )
            })}
          </div>
          <p className="mt-3 text-xs text-stone-500">Filled = answered · ⚑ = flagged · gold ring = where you are now.</p>
          <div className="mt-4 flex justify-end gap-2">
            <button className={btnGhost} onClick={() => setShowNav(false)}>Keep going</button>
            <button className={btnPrimary} onClick={() => { setShowNav(false); setConfirming(true) }}>Submit paper…</button>
          </div>
        </Modal>
      )}

      {confirming && (
        <Modal title="Submit this paper?" onClose={() => !submitting && setConfirming(false)}>
          <p className="text-sm text-stone-600">
            {practical ? (
              <>
                You have typed an answer for <b>{partsFilled}</b> of <b>{partsTotal}</b> parts across {n} stations.
                {partsTotal - partsFilled > 0 && <> <b className="text-red-600">{partsTotal - partsFilled} blank</b> will score nothing.</>}
                {' '}After submitting you can’t change your answers; you will see the model answers and mark yourself.
              </>
            ) : (
              <>
                You have answered <b>{answeredCount}</b> of <b>{n}</b> questions.
                {n - answeredCount > 0 && <> <b className="text-red-600">{n - answeredCount} unanswered</b> will count as wrong.</>}
              </>
            )}
            {flaggedCount > 0 && <> {flaggedCount} flagged for review.</>}
            {left > 0 && <> You still have {fmtClock(left)} left.</>}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <button className={btnGhost} disabled={submitting} onClick={() => setConfirming(false)}>Keep going</button>
            <button className={btnPrimary} disabled={submitting} onClick={submit}>{submitting ? 'Submitting…' : 'Submit now'}</button>
          </div>
        </Modal>
      )}

      {submitting && !confirming && (
        <Modal title="Submitting…" onClose={() => {}}>
          <p className="text-sm text-stone-600">{practical ? 'Saving your answers.' : 'Saving your answers and marking the paper.'} This takes a moment.</p>
        </Modal>
      )}
    </div>
  )
}
