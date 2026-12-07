// Phase 12: Help & Resources (/help), every role. GP1 Table 32 lists it in
// the sidebar's bottom group; the design has no screenshot for it.
//
// Static content: a short "getting started" path for the signed-in role, and
// answers to the questions people ask most, written for this app (each one
// describes what the app really does). Nothing is fetched.
import { Link } from 'react-router-dom';
import { useAuth } from '../../auth/useAuth';
import { ROLES } from '../../auth/roles';
import { IDLE_TIMEOUT_MINUTES } from '../../auth/useIdleLogout';
import Icon from '../../components/Icon';
import PageHeader from '../PageHeader';
import '../dashboard.css';   // .link-arrow
import './help.css';

const { TRAINEE, TRAINER, ADMIN } = ROLES;

// Getting started: [icon, title, text, link, link label]
const STEPS = {
  [TRAINEE]: [
    ['home', 'See where you stand', 'My Dashboard shows your overall progress, next due date, recent activity and courses the AI Assistant suggests.', '/dashboard', 'Open My Dashboard'],
    ['book', 'Work through your courses', 'Training Materials lists the courses in your plans. Open one, study the material and move your progress along. Lessons you read in the app end with a short quiz.', '/materials', 'Open Training Materials'],
    ['chat', 'Ask the AI Assistant', 'Ask about procedures in plain words. Answers come only from the approved SOP documents and show which document they used.', '/assistant', 'Open the AI Assistant'],
    ['star', 'Rate each course', 'Once you have started a course you can rate it and leave a comment. Trainers use it to improve the training.', '/materials', 'Rate a course'],
  ],
  [TRAINER]: [
    ['chart', 'Check your cohort', 'Trainer Overview shows who is on track, who needs attention and where the knowledge gaps are.', '/trainer', 'Open Trainer Overview'],
    ['layers', 'Build a training plan', 'Create a plan, add courses in order, then publish it. Only published plans can be assigned.', '/plans', 'Open Training Plans'],
    ['users', 'Assign and follow up', 'Assign a plan to trainees or a whole department, then follow each trainee’s progress in My Trainees.', '/trainees', 'Open My Trainees'],
    ['file', 'Export a report', 'Reports gives cohort progress, plan completion, feedback, knowledge gaps and ROI as PDF or CSV.', '/reports', 'Open Reports'],
  ],
  [ADMIN]: [
    ['users', 'Invite people', 'User Management creates accounts. Each new user gets a one-time link to set their own password; you send it to them.', '/admin/users', 'Open User Management'],
    ['database', 'Load the SOPs', 'Upload approved procedures to the SOP Library. The AI Assistant answers from the documents marked Ready.', '/admin/sop-library', 'Open the SOP Library'],
    ['shield', 'Keep an eye on the system', 'System Health checks the database, AI services, SOP index, storage and response times.', '/admin/system-health', 'Open System Health'],
    ['history', 'Review what happened', 'The Audit Log records sign-ins and every admin change. The Assistant Log shows what the assistant was asked and where it could not answer.', '/admin/audit-log', 'Open the Audit Log'],
  ],
};

// FAQ: [question, answer, roles]. Answers describe what this app does.
const FAQ = [
  ['I forgot my password. What do I do?',
    'Ask your administrator for a password reset link. It works once and expires. If you still know your password, you can change it at any time in Settings.',
    [TRAINEE, TRAINER, ADMIN]],
  ['Why was I signed out?',
    `For security you are signed out after ${IDLE_TIMEOUT_MINUTES} minutes without activity. Two minutes before that, the app asks whether you are still there. You are also signed out at once if your account is deactivated.`,
    [TRAINEE, TRAINER, ADMIN]],
  ['Where do the AI Assistant’s answers come from?',
    'Only from the SOP documents in the SOP Library. Each answer lists its sources as numbered citations, and you can open the document to check. If the documents do not cover a question, the assistant says so instead of guessing.',
    [TRAINEE, TRAINER, ADMIN]],
  ['Can other people read my questions to the AI Assistant?',
    'Your conversations are yours: no other user can open them. Administrators can review the questions asked (shown with the asker’s role, never the name) to find gaps in the SOPs.',
    [TRAINEE, TRAINER, ADMIN]],
  ['How is my progress counted?',
    'Each course moves through steps: opened (0%), in progress (25, 50, 75%) and completed (100%). A plan’s progress is the average of its courses. For lessons read in the app, each section counts 25% and passing the quiz completes the course.',
    [TRAINEE]],
  ['What happens if I fail a quiz?',
    'You can try again as many times as you need. The result tells you which questions were wrong, so re-read those sections first. Your pass mark is 4 out of 5.',
    [TRAINEE]],
  ['How do I get a certificate?',
    'When every course in a plan is complete, the plan appears under Certifications in Training Materials with a Download certificate button.',
    [TRAINEE]],
  ['Why can’t I assign my new plan?',
    'New plans start as drafts so you can add and order courses first. Publish the plan (it needs at least one course) and it can then be assigned.',
    [TRAINER, ADMIN]],
  ['What counts as a knowledge gap?',
    'A course is flagged when trainees often ask the AI Assistant about it, when questions about it go unanswered, or when many quiz attempts on it fail. Trainer Overview and the Knowledge Gaps report show why each course was flagged.',
    [TRAINER, ADMIN]],
  ['Are the ROI figures real?',
    'The calculation is real, but cost per training hour, platform cost and the value of each KPI are stated demo assumptions. The Analytics page shows every assumption next to the result.',
    [TRAINER, ADMIN]],
  ['Why can’t I delete a course or plan?',
    'Deleting would erase training history. A course that trainees have started, or a plan that has been assigned, is kept. You can still rename it or replace its material.',
    [TRAINER, ADMIN]],
  ['How do I remove someone’s access?',
    'Deactivate the account in User Management. It takes effect on their next click; their records stay in the database and the audit log, and dashboards and reports leave them out. You can reactivate it later.',
    [ADMIN]],
];

export default function Help() {
  const { user } = useAuth();
  const steps = STEPS[user.role] || [];
  const faq = FAQ.filter(([, , roles]) => roles.includes(user.role));

  return (
    <>
      <PageHeader
        eyebrow="Support"
        title="Help & Resources"
        subtitle={`How to get the most out of RJ Training as a ${user.role.toLowerCase()}.`}
      />

      <section className="card panel" aria-labelledby="help-start">
        <h2 className="panel__title" id="help-start">Getting started</h2>
        <ol className="help-steps">
          {steps.map(([icon, title, text, to, label]) => (
            <li key={title} className="help-step">
              <span className="help-step__icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
              <div>
                <h3>{title}</h3>
                <p>{text}</p>
                <Link to={to} className="link-arrow">{label} <Icon name="arrowRight" size={13} /></Link>
              </div>
            </li>
          ))}
        </ol>
      </section>

      <div className="help-grid">
        <section className="card panel" aria-labelledby="help-faq">
          <h2 className="panel__title" id="help-faq">Frequently asked questions</h2>
          <div className="panel__body help-faq">
            {faq.map(([q, a]) => (
              <details key={q}>
                <summary>{q}</summary>
                <p>{a}</p>
              </details>
            ))}
          </div>
        </section>

        <aside className="card panel help-contact" aria-labelledby="help-contact">
          <h2 className="panel__title" id="help-contact">Still need help?</h2>
          <div className="panel__body">
            <p>
              <strong>Questions about a procedure</strong>
              Ask the AI Assistant. It answers from the approved SOPs and shows its sources.
            </p>
            <Link to="/assistant" className="link-arrow">Open the AI Assistant <Icon name="arrowRight" size={13} /></Link>
            <p>
              <strong>Problems with your account</strong>
              {user.role === ADMIN
                ? 'Check System Health first; it says which part is not working and what to do.'
                : 'Contact your administrator: they can send a new sign-in link or fix your role and department.'}
            </p>
            <p>
              <strong>Search</strong>
              Use the search box in the top bar to jump to a page, course, plan, document or person.
            </p>
          </div>
        </aside>
      </div>
    </>
  );
}
