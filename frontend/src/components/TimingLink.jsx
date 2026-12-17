import { Link } from 'react-router-dom'
import { Timer } from 'lucide-react'

/** Ingresso all'editor dei tempi delle righe, con lo stato della sincronizzazione. */
export default function TimingLink({ to, timing }) {
  const lines = Array.isArray(timing?.lines) ? timing.lines : []
  const done = lines.filter((l) => l.t !== null).length
  return (
    <Link
      to={to}
      data-testid="timing-link"
      className="mb-3 inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-900 border border-gray-800 text-xs text-gray-300 hover:border-gray-700"
    >
      <Timer className={`w-4 h-4 ${lines.length ? 'text-green-400' : 'text-gray-500'}`} />
      {lines.length ? (
        <span>
          <span className="font-semibold text-green-400">Sincronizzato</span>
          <span className="text-gray-500"> · {done}/{lines.length} righe · modifica i tempi</span>
        </span>
      ) : (
        <span>Sincronizza i tempi delle righe</span>
      )}
    </Link>
  )
}
