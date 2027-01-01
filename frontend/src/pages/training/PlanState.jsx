// Phase 12 (GP1 Fig. 23): a plan's Draft / Published state.
import Badge from '../../components/Badge';

export function PlanStateBadge({ status }) {
  return status === 'draft'
    ? <Badge tone="warning" dot>Draft</Badge>
    : <Badge tone="success" dot>Published</Badge>;
}
