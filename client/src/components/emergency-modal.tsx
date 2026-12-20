import { Dialog,DialogContent,DialogHeader,DialogTitle } from '@/components/ui/dialog';
import EmergencyPanel from './emergency-panel';
export default function EmergencyModal({isOpen,onClose}:{isOpen:boolean;onClose:()=>void}){return <Dialog open={isOpen} onOpenChange={onClose}><DialogContent className="w-[calc(100vw-2rem)] max-w-lg max-h-[90vh] overflow-y-auto" aria-describedby="sos-description"><DialogHeader><DialogTitle>Kavach SOS</DialogTitle></DialogHeader><p id="sos-description" className="sr-only">Emergency helper response and live status</p><EmergencyPanel/></DialogContent></Dialog>;}
