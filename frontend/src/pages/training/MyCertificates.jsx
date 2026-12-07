// Phase 12: the "Certifications" tab of My Materials (design:
// Training_material.png). One certificate per completed plan, as a PDF built
// by the API on request (GET /api/me/plans/:id/certificate); nothing new is
// stored. Plans still in progress are listed underneath with what is left.
import { useState } from 'react';
import { getErrorMessage } from '../../api/client';
import { downloadCertificate } from '../../api/me';
import Badge from '../../components/Badge';
import Button from '../../components/Button';
import Icon from '../../components/Icon';
import ProgressBar from '../../components/ProgressBar';
import { formatDateTime, plural } from '../../utils/format';

export default function MyCertificates({ plans }) {
  const [busy, setBusy] = useState(null);     // planId being downloaded
  const [error, setError] = useState(null);

  const earned = plans.filter((p) => p.status === 'completed');
  const open = plans.filter((p) => p.status !== 'completed' && p.totalCourses > 0);

  const download = async (plan) => {
    setBusy(plan.planId);
    setError(null);
    try {
      await downloadCertificate(plan);
    } catch (err) {
      setError(getErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  if (plans.length === 0) {
    return (
      <div className="empty-state">
        <strong>No training assigned yet</strong>
        <span>Finish every course in a training plan to earn its certificate.</span>
      </div>
    );
  }

  return (
    <div className="certs">
      {error && <p className="inline-error" role="alert">{error}</p>}

      {earned.length === 0 ? (
        <div className="empty-state">
          <strong>No certificates yet</strong>
          <span>Finish every course in a training plan to earn its certificate.</span>
        </div>
      ) : (
        <ul className="cert-list">
          {earned.map((plan) => (
            <li key={plan.planId} className="cert-row">
              <span className="cert-row__icon" aria-hidden="true"><Icon name="star" size={18} /></span>
              <div className="cert-row__text">
                <strong>{plan.planName}</strong>
                <span className="table__sub">
                  {plural(plan.totalCourses, 'course')} completed
                  {plan.lastActivityAt && ` · ${formatDateTime(plan.lastActivityAt)}`}
                </span>
              </div>
              <Badge tone="success" dot>Earned</Badge>
              <Button variant="secondary" size="sm" icon="download" loading={busy === plan.planId}
                onClick={() => download(plan)} aria-label={`Download the certificate for ${plan.planName}`}>
                Download certificate
              </Button>
            </li>
          ))}
        </ul>
      )}

      {open.length > 0 && (
        <>
          <h3 className="certs__sub">Still to earn</h3>
          <ul className="cert-list">
            {open.map((plan) => (
              <li key={plan.planId} className="cert-row cert-row--open">
                <span className="cert-row__icon" aria-hidden="true"><Icon name="lock" size={16} /></span>
                <div className="cert-row__text">
                  <strong>{plan.planName}</strong>
                  <span className="table__sub">
                    {plan.totalCourses - plan.completedCourses} of {plural(plan.totalCourses, 'course')} to go
                  </span>
                </div>
                <div className="cert-row__progress">
                  <ProgressBar value={plan.completionPct} label={`${plan.planName} progress`} />
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
