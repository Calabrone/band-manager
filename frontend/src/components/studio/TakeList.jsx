import { useNavigate } from 'react-router-dom'
import { Layers, MapPin, MessageSquare, Music, Scissors, Share2, Video } from 'lucide-react'
import { useShare } from '../../lib/useShare'
import { takePath } from '../../lib/takeOwner'
import { formatDuration, formatSize } from './ui'

export function TakeRow({ take, baseTitle, onOpen, onShare }) {
  const Icon = take.kind === 'video' ? Video : Music
  const trimmed = take.trim_start_ms !== null
  return (
    <div
      onClick={onOpen}
      data-share-id={`take-${take.id}`}
      className="flex items-start gap-3 px-4 py-3 bg-gray-900 border-b border-gray-800 active:bg-gray-800 cursor-pointer select-none"
    >
      <div className="w-10 h-10 rounded-lg bg-gray-800 flex items-center justify-center flex-shrink-0">
        <Icon className="w-5 h-5 text-gray-400" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-white font-medium text-sm truncate">{take.title}</p>
        <p className="text-xs text-gray-500">
          {take.username} · {formatDuration(take.duration_ms)} · {formatSize(take.size)}
        </p>
        {take.description && <p className="text-xs text-gray-400 truncate mt-0.5">{take.description}</p>}
        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 mt-1 text-[11px] text-gray-500">
          {take.base_take_id && (
            <span className="flex items-center gap-1 text-purple-300">
              <Layers className="w-3 h-3" />
              sopra a «{baseTitle ?? '…'}»
            </span>
          )}
          {trimmed && (
            <span className="flex items-center gap-1">
              <Scissors className="w-3 h-3" />
              taglio impostato
            </span>
          )}
          {take.marker_count > 0 && (
            <span className="flex items-center gap-1"><MapPin className="w-3 h-3" />{take.marker_count}</span>
          )}
          {take.comment_count > 0 && (
            <span className="flex items-center gap-1"><MessageSquare className="w-3 h-3" />{take.comment_count}</span>
          )}
        </div>
      </div>
      <button
        type="button"
        onClick={(e) => { e.stopPropagation(); onShare() }}
        className="p-2 -mr-2 text-gray-500 hover:text-brand-300 flex-shrink-0"
        aria-label={`Condividi «${take.title}»`}
        data-testid="share-action"
      >
        <Share2 className="w-4 h-4" />
      </button>
    </div>
  )
}

/**
 * Lista dei contenuti di un proprietario (brano di prova o brano del repertorio, lib/takeOwner.js):
 * apertura del contenuto, titolo della base per le sovraincisioni, condivisione.
 */
export default function TakeList({ takes, owner, title }) {
  const navigate = useNavigate()
  const share = useShare()
  const titles = Object.fromEntries(takes.map((t) => [t.id, t.title]))
  return takes.map((t) => (
    <TakeRow
      key={t.id}
      take={t}
      baseTitle={titles[t.base_take_id]}
      onOpen={() => navigate(takePath(owner, t.id))}
      onShare={() => share({ kind: 'take', ctx: { title, item: t.title, owner: owner.type }, path: takePath(owner, t.id) })}
    />
  ))
}
