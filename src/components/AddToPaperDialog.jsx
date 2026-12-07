import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { Modal, Notice, btnDark, btnGhost, inputCls } from './ui'

const CHUNK = 80 // keeps the request address short when many questions are ticked

// "Add to paper…" from the Questions page: puts the ticked questions into a mock paper. A multiple-choice paper takes
// multiple-choice questions and a practical paper takes photo stations; anything of the other kind is skipped and reported.
export default function AddToPaperDialog({ ids, onClose, onDone }) {
  const [papers, setPapers] = useState(null)
  const [paperId, setPaperId] = useState('')
  const [newTitle, setNewTitle] = useState('')
  const [newType, setNewType] = useState('mcq')
  const [kinds, setKinds] = useState(null) // { mcq: n, station: n } among the ticked questions
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    supabase
      .from('mock_papers')
      .select('id,title,status,paper_type')
      .is('released_at', null)
      .order('created_at', { ascending: false })
      .then(({ data, error: err }) => {
        if (err) setError(err.message)
        setPapers(data || [])
      })
  }, [])

  // count what was ticked, so the new-paper type can default to what most of it is
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const k = { mcq: 0, station: 0 }
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { data } = await supabase.from('questions').select('id,question_type').in('id', ids.slice(i, i + CHUNK))
        for (const q of data || []) k[q.question_type] = (k[q.question_type] || 0) + 1
      }
      if (cancelled) return
      setKinds(k)
      if (k.station > k.mcq) setNewType('practical')
    })()
    return () => { cancelled = true }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids.join(',')])

  const chosen = papers?.find((p) => p.id === paperId)
  const type = paperId === 'new' ? newType : chosen?.paper_type || 'mcq'
  const want = type === 'practical' ? 'station' : 'mcq'
  const noun = type === 'practical' ? 'photo station' : 'multiple-choice question'

  async function submit() {
    setBusy(true)
    setError('')
    try {
      if (!paperId) throw new Error('Choose a paper, or create a new one.')
      // only questions of the paper's own kind can go in it
      const mcq = []
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { data, error: err } = await supabase.from('questions').select('id,question_type').in('id', ids.slice(i, i + CHUNK))
        if (err) throw err
        mcq.push(...(data || []).filter((q) => q.question_type === want).map((q) => q.id))
      }
      const skipped = ids.length - mcq.length
      if (!mcq.length) throw new Error(`None of the ticked questions are ${noun}s, which is all this ${type === 'practical' ? 'practical' : 'multiple-choice'} paper can hold.`)

      let target = paperId
      let title = papers.find((p) => p.id === paperId)?.title
      if (paperId === 'new') {
        if (!newTitle.trim()) throw new Error('Give the new paper a name.')
        const { data, error: err } = await supabase.from('mock_papers').insert({ title: newTitle.trim(), duration_minutes: newType === 'practical' ? 60 : 90, paper_type: newType }).select('id,title').single()
        if (err) throw err
        target = data.id
        title = data.title
      }

      const { data: existing, error: eErr } = await supabase.from('mock_paper_questions').select('question_id,position').eq('paper_id', target)
      if (eErr) throw eErr
      const have = new Set(existing.map((r) => r.question_id))
      const start = existing.reduce((m, r) => Math.max(m, r.position), 0)
      const fresh = mcq.filter((id) => !have.has(id))
      if (fresh.length) {
        const { error: err } = await supabase.from('mock_paper_questions').insert(fresh.map((question_id, i) => ({ paper_id: target, question_id, position: start + i + 1 })))
        if (err) throw err
      }
      const bits = [`Added ${fresh.length} question${fresh.length === 1 ? '' : 's'} to “${title}”`]
      if (mcq.length - fresh.length > 0) bits.push(`${mcq.length - fresh.length} were already in it`)
      if (skipped > 0) bits.push(`${skipped} ${type === 'practical' ? 'multiple-choice question' : 'photo station'}${skipped === 1 ? '' : 's'} skipped (wrong kind for this paper)`)
      onDone(`${bits.join('; ')}. They are now hidden from students’ normal practice until the paper is released.`)
    } catch (e) {
      setError(e.message || 'Could not add them.')
      setBusy(false)
    }
  }

  return (
    <Modal title={`Add ${ids.length} question${ids.length === 1 ? '' : 's'} to a paper`} onClose={onClose}>
      <Notice tone="error">{error}</Notice>
      <p className="text-sm text-stone-600">
        Questions in a mock paper are <b>hidden from students’ normal practice</b>, including from students who already answered them, until you release the paper. A multiple-choice paper takes multiple-choice questions and a practical paper takes photo stations; the other kind is skipped.
      </p>
      <div className="mt-3 space-y-2">
        <select className={inputCls} value={paperId} onChange={(e) => setPaperId(e.target.value)} disabled={papers === null}>
          <option value="">Choose a paper…</option>
          {(papers || []).map((p) => <option key={p.id} value={p.id}>{p.title} ({p.paper_type === 'practical' ? 'practical' : 'multiple choice'}, {p.status})</option>)}
          <option value="new">＋ New paper…</option>
        </select>
        {paperId === 'new' && (
          <>
            <input className={inputCls} autoFocus placeholder={newType === 'practical' ? 'Paper name, e.g. "Practical Mock 1"' : 'Paper name, e.g. "Mock Paper 1"'} value={newTitle} onChange={(e) => setNewTitle(e.target.value)} maxLength={120} />
            <select className={inputCls} value={newType} onChange={(e) => setNewType(e.target.value)} aria-label="Type of paper">
              <option value="mcq">Multiple-choice paper</option>
              <option value="practical">Practical paper (photo stations, self-marked)</option>
            </select>
          </>
        )}
        {kinds && paperId && (kinds[want] || 0) < ids.length && (
          <p className="text-xs text-amber-700">
            {kinds[want] || 0} of the {ids.length} ticked are {noun}s; the other {ids.length - (kinds[want] || 0)} will be skipped.
          </p>
        )}
      </div>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className={btnGhost} onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className={btnDark} onClick={submit} disabled={busy || !paperId}>{busy ? 'Adding…' : 'Add to paper'}</button>
      </div>
    </Modal>
  )
}
