import { useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Circle, Upload } from 'lucide-react'
import { trackStep } from '../../lib/onboarding'
import { recordPath, takePath } from '../../lib/takeOwner'
import TakeUpload from './TakeUpload'
import { btnSecondary } from './ui'

/**
 * Aggiunta di un contenuto a un proprietario (lib/takeOwner.js): registrazione nell'app (StudioRecord)
 * o caricamento di un file (TakeUpload). Restituisce le due azioni e il dialog da montare.
 */
export function useAddTake(owner) {
  const navigate = useNavigate()
  const [uploading, setUploading] = useState(false)
  const dialog = uploading ? (
    <TakeUpload
      owner={owner}
      onClose={() => setUploading(false)}
      onUploaded={(take) => {
        setUploading(false)
        trackStep('take')
        navigate(takePath(owner, take.id), { state: { justUploaded: true } })
      }}
    />
  ) : null
  return {
    record: () => navigate(recordPath(owner)),
    upload: () => setUploading(true),
    dialog,
  }
}

/** I due pulsanti «Registra / Carica file» della Sala prove. */
export default function AddTakeButtons({ owner, tour }) {
  const { record, upload, dialog } = useAddTake(owner)
  return (
    <>
      <div data-tour={tour} className="grid grid-cols-2 gap-2 px-4 py-3">
        <button onClick={record} className={`${btnSecondary} py-3`}>
          <Circle className="w-4 h-4 text-red-400 fill-current" />
          Registra
        </button>
        <button onClick={upload} className={`${btnSecondary} py-3`}>
          <Upload className="w-4 h-4" />
          Carica file
        </button>
      </div>
      {dialog}
    </>
  )
}
