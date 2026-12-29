import type { Report } from '@shared/schema';

export function distanceMeters(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const radians = Math.PI / 180;
  const dLat = (bLat - aLat) * radians;
  const dLng = (bLng - aLng) * radians;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(aLat * radians) * Math.cos(bLat * radians) * Math.sin(dLng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(h), Math.sqrt(1 - h));
}

const severity: Record<string, number> = { assault: 5, stalking: 4, harassment: 3, theft: 2, other: 2 };

export function reportRisk(report: Pick<Report, 'incidentType' | 'datetime'>, now = Date.now()): number {
  const ageDays = Math.max(0, (now - new Date(report.datetime).getTime()) / 86400000);
  return (severity[report.incidentType] || 2) * Math.exp(-ageDays / 180);
}

// This is a transparent keyword cue for review, not a decision or a claim
// about the reporter's emotional state.
export function reviewCue(description: string | null, incidentType: string): { label: string; reason: string } {
  const text = `${incidentType} ${description || ''}`.toLowerCase();
  if (/\b(weapon|knife|gun|attack|assault|threat|kill|rape|urgent|help)\b/.test(text))
    return { label: 'urgent language', reason: 'Contains words associated with immediate danger; review promptly.' };
  if (/\b(follow|stalk|harass|unsafe|fear|scared)\b/.test(text))
    return { label: 'safety concern', reason: 'Contains words associated with a safety concern.' };
  return { label: 'standard review', reason: 'No urgency keywords found. This does not measure credibility.' };
}
