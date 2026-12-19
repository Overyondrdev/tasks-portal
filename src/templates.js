// Project templates. Built in (marketing and product, laid out from common practice), plus any template a workspace
// makes: "New template" (blank or from another template), or "Save as template" on a project. Templates are projects
// (is_template = 1) that people open and edit like any project: stages (sections), tasks, timing on the Timeline.
//
// Timing is relative to the project's start (Day 0): `s` is the day a task starts, `d` the day it is due, so a task
// has a duration and the Timeline shows a bar. `after` lists the tasks (by `k`) it waits for: those become
// dependencies ("waits for"), and moving one later moves the tasks after it (src/tasks.js shiftDependents). A project
// made from a template can be planned forward from a start date or back from a launch date (src/projects.js).
//
// Built-in templates hold structure only (stages, steps, rough timing, checklists). They make no claims and contain
// no statistics; teams copy them ("Customize") and edit the copy to fit how they work.

export const KINDS = ['marketing', 'product', 'other'];

export const BUILT_IN = [
  // ------------------------------------------------------------------ marketing
  {
    id: 'campaign',
    kind: 'marketing',
    name: 'Campaign launch',
    about: 'Brief, create, review and launch a campaign, then measure it. About five weeks.',
    board_by: 'section',
    sections: [
      { name: 'Plan', tasks: [
        { k: 'brief', title: 'Write the campaign brief', s: 0, d: 2, checklist: ['Goal and audience', 'Key message', 'Channels', 'Budget', 'Success measures'] },
        { k: 'agree', title: 'Agree the brief with stakeholders', s: 3, d: 4, after: ['brief'] },
        { k: 'date', title: 'Set the launch date', s: 4, d: 5, after: ['agree'] },
      ] },
      { name: 'Create', tasks: [
        { k: 'copy', title: 'Write the copy', s: 5, d: 9, after: ['date'] },
        { k: 'design', title: 'Design the creative', s: 5, d: 11, after: ['date'] },
        { k: 'page', title: 'Build the landing page', s: 9, d: 12, after: ['copy'] },
      ] },
      { name: 'Review', tasks: [
        { k: 'review', title: 'Review copy and creative', s: 12, d: 13, after: ['design', 'page'] },
        { k: 'legal', title: 'Legal and brand check', s: 13, d: 14, after: ['review'] },
      ] },
      { name: 'Launch', tasks: [
        { k: 'schedule', title: 'Schedule the posts and emails', s: 14, d: 15, after: ['legal'] },
        { k: 'launch', title: 'Launch', s: 16, d: 16, priority: 'high', after: ['schedule'] },
      ] },
      { name: 'Measure', tasks: [
        { k: 'week1', title: 'Share first-week results', s: 20, d: 23, after: ['launch'] },
        { k: 'learn', title: 'Write what we learned', s: 27, d: 30, after: ['week1'] },
      ] },
    ],
  },
  {
    id: 'print',
    kind: 'marketing',
    name: 'Print piece (brochure, flyer)',
    about: 'From brief to printed copies: content, design, reviews, proofs and print. About five weeks.',
    board_by: 'section',
    sections: [
      { name: 'Brief', tasks: [
        { k: 'brief', title: 'Write the brief: audience, format, quantity, deadline', s: 0, d: 2, checklist: ['Audience and use', 'Format and size', 'Quantity', 'Where it ships', 'Budget'] },
        { k: 'quote', title: 'Get a print quote and schedule', s: 1, d: 4, after: ['brief'] },
      ] },
      { name: 'Content', tasks: [
        { k: 'copy', title: 'Write the copy', s: 3, d: 8, after: ['brief'] },
        { k: 'facts', title: 'Check every claim, statistic and source', s: 8, d: 10, after: ['copy'] },
        { k: 'photos', title: 'Pick approved photos from the Asset Library', s: 3, d: 7, after: ['brief'] },
      ] },
      { name: 'Design', tasks: [
        { k: 'layout', title: 'Design the layout', s: 10, d: 15, after: ['facts', 'photos'] },
        { k: 'r1', title: 'Review round 1', s: 15, d: 17, after: ['layout'] },
        { k: 'r2', title: 'Changes and review round 2', s: 17, d: 20, after: ['r1'] },
      ] },
      { name: 'Approve', tasks: [
        { k: 'signoff', title: 'Final sign-off (brand, legal)', s: 20, d: 22, after: ['r2'] },
        { k: 'master', title: 'Make the print master (PDF/X, bleed, crop marks)', s: 22, d: 23, after: ['signoff'] },
      ] },
      { name: 'Print', tasks: [
        { k: 'proof', title: 'Check the printer’s proof', s: 23, d: 25, after: ['master', 'quote'] },
        { k: 'print', title: 'Print and deliver', s: 25, d: 32, priority: 'high', after: ['proof'] },
        { k: 'file', title: 'Add the final files to the Asset Library', s: 32, d: 33, after: ['print'] },
      ] },
    ],
  },
  {
    id: 'webinar',
    kind: 'marketing',
    name: 'Webinar',
    about: 'Topic and speakers, registration, promotion, the live session and follow-up. About six weeks.',
    board_by: 'section',
    sections: [
      { name: 'Plan', tasks: [
        { k: 'topic', title: 'Choose the topic and the audience', s: 0, d: 3 },
        { k: 'speakers', title: 'Confirm speakers and the date', s: 3, d: 8, after: ['topic'] },
        { k: 'platform', title: 'Set up the webinar platform', s: 8, d: 10, after: ['speakers'] },
      ] },
      { name: 'Promote', tasks: [
        { k: 'page', title: 'Build the registration page', s: 10, d: 13, after: ['platform'] },
        { k: 'emails', title: 'Invitation and reminder emails', s: 13, d: 16, after: ['page'] },
        { k: 'social', title: 'Social posts', s: 13, d: 16, after: ['page'] },
      ] },
      { name: 'Prepare', tasks: [
        { k: 'slides', title: 'Slides and talking points', s: 16, d: 30, after: ['speakers'] },
        { k: 'dry', title: 'Dry run with the speakers', s: 31, d: 33, after: ['slides'] },
      ] },
      { name: 'Live', tasks: [
        { k: 'live', title: 'Run the webinar', s: 35, d: 35, priority: 'high', after: ['dry', 'emails', 'social'] },
      ] },
      { name: 'Follow up', tasks: [
        { k: 'recording', title: 'Send the recording and slides', s: 36, d: 37, after: ['live'] },
        { k: 'leads', title: 'Hand interested contacts to sales', s: 36, d: 38, after: ['live'] },
        { k: 'recap', title: 'Share attendance and what we learned', s: 38, d: 42, after: ['recording'] },
      ] },
    ],
  },
  {
    id: 'event',
    kind: 'marketing',
    name: 'Event or trade show',
    about: 'Everything before, during and after an event or trade show. About five weeks.',
    board_by: 'section',
    sections: [
      { name: 'Before', tasks: [
        { k: 'venue', title: 'Confirm the venue and dates', s: 0, d: 1, priority: 'high' },
        { k: 'travel', title: 'Book travel and hotels', s: 2, d: 7, after: ['venue'] },
        { k: 'booth', title: 'Order the booth and print', s: 2, d: 14, after: ['venue'], checklist: ['Booth graphics', 'Banners', 'Handouts', 'Business cards'] },
        { k: 'invites', title: 'Plan the invitations', s: 7, d: 14, after: ['venue'] },
        { k: 'ship', title: 'Ship materials', s: 15, d: 21, after: ['booth'] },
      ] },
      { name: 'At the event', tasks: [
        { k: 'setup', title: 'Set up the booth', s: 28, d: 28, after: ['ship', 'travel'] },
        { k: 'leads', title: 'Collect leads', s: 28, d: 29, after: ['setup'] },
      ] },
      { name: 'After', tasks: [
        { k: 'follow', title: 'Send follow-ups to leads', s: 30, d: 32, after: ['leads'] },
        { k: 'recap', title: 'Share photos and a recap', s: 30, d: 33, after: ['leads'] },
        { k: 'next', title: 'Note what to change next time', s: 33, d: 35, after: ['recap'] },
      ] },
    ],
  },
  {
    id: 'content',
    kind: 'marketing',
    name: 'Content calendar',
    about: 'A steady flow of posts, articles and newsletters, from idea to published.',
    board_by: 'section',
    sections: [
      { name: 'Ideas', tasks: [
        { title: 'Add ideas for next month', d: 3, recurrence: { freq: 'monthly', interval: 1 } },
      ] },
      { name: 'Writing', tasks: [
        { title: 'Monthly newsletter', d: 10, recurrence: { freq: 'monthly', interval: 1 } },
      ] },
      { name: 'Review', tasks: [] },
      { name: 'Scheduled', tasks: [] },
      { name: 'Published', tasks: [
        { title: 'Weekly social round-up', d: 4, recurrence: { freq: 'weekly', interval: 1 } },
      ] },
    ],
  },
  // ------------------------------------------------------------------ product
  {
    id: 'product-launch',
    kind: 'product',
    name: 'Product launch',
    about: 'Take a new product from readiness to launch: positioning, sales enablement, assets, launch and review. About eight weeks.',
    board_by: 'section',
    sections: [
      { name: 'Define', tasks: [
        { k: 'brief', title: 'Launch brief: who it’s for, the problem, the goal', s: 0, d: 4, checklist: ['Audience', 'Problem it solves', 'Launch goal', 'Launch date', 'Owner per workstream'] },
        { k: 'ready', title: 'Confirm product readiness and availability date', s: 2, d: 7 },
        { k: 'position', title: 'Positioning and key messages', s: 5, d: 12, after: ['brief'] },
        { k: 'pricing', title: 'Confirm pricing and packaging', s: 5, d: 12, after: ['brief'] },
      ] },
      { name: 'Build', tasks: [
        { k: 'assets', title: 'Product photos and video', s: 12, d: 24, after: ['position', 'ready'] },
        { k: 'web', title: 'Website and product page', s: 14, d: 28, after: ['position'] },
        { k: 'collateral', title: 'Sales one-pager and deck', s: 14, d: 26, after: ['position', 'pricing'] },
        { k: 'support', title: 'Support articles and FAQs', s: 18, d: 30, after: ['ready'] },
      ] },
      { name: 'Enable', tasks: [
        { k: 'training', title: 'Train sales and Partner Success', s: 30, d: 35, after: ['collateral', 'support'] },
        { k: 'golive', title: 'Go / no-go check', s: 36, d: 37, priority: 'high', after: ['training', 'web', 'assets'] },
      ] },
      { name: 'Launch', tasks: [
        { k: 'announce', title: 'Announce: email, social, press', s: 38, d: 38, priority: 'high', after: ['golive'] },
        { k: 'monitor', title: 'Watch questions and early feedback', s: 38, d: 45, after: ['announce'] },
      ] },
      { name: 'Review', tasks: [
        { k: 'review', title: 'Launch review: results and lessons', s: 50, d: 56, after: ['monitor'] },
      ] },
    ],
  },
  {
    id: 'feature-release',
    kind: 'product',
    name: 'Feature or update release',
    about: 'Ship an improvement and tell the people it matters to: release notes, help, internal heads-up. About three weeks.',
    board_by: 'section',
    sections: [
      { name: 'Prepare', tasks: [
        { k: 'scope', title: 'Confirm what ships and when', s: 0, d: 2 },
        { k: 'who', title: 'Decide who needs to know (customers, sales, support)', s: 1, d: 3, after: ['scope'] },
      ] },
      { name: 'Write', tasks: [
        { k: 'notes', title: 'Release notes', s: 3, d: 8, after: ['who'] },
        { k: 'help', title: 'Update help articles and screenshots', s: 3, d: 10, after: ['scope'] },
        { k: 'internal', title: 'Internal heads-up for sales and support', s: 8, d: 10, after: ['notes'] },
      ] },
      { name: 'Release', tasks: [
        { k: 'check', title: 'Final check before release', s: 11, d: 12, after: ['help', 'internal'] },
        { k: 'release', title: 'Release and announce', s: 13, d: 13, priority: 'high', after: ['check'] },
      ] },
      { name: 'After', tasks: [
        { k: 'feedback', title: 'Collect feedback and questions', s: 13, d: 20, after: ['release'] },
      ] },
    ],
  },
  {
    id: 'research',
    kind: 'product',
    name: 'Customer research sprint',
    about: 'Plan, recruit, interview and share what customers told us. About four weeks.',
    board_by: 'section',
    sections: [
      { name: 'Plan', tasks: [
        { k: 'questions', title: 'Write the research questions', s: 0, d: 3 },
        { k: 'who', title: 'Choose who to talk to', s: 2, d: 5, after: ['questions'] },
      ] },
      { name: 'Recruit', tasks: [
        { k: 'invite', title: 'Invite participants and book times', s: 5, d: 12, after: ['who'] },
        { k: 'guide', title: 'Interview guide and consent form', s: 5, d: 10, after: ['questions'] },
      ] },
      { name: 'Interview', tasks: [
        { k: 'interviews', title: 'Run the interviews', s: 12, d: 20, after: ['invite', 'guide'] },
      ] },
      { name: 'Share', tasks: [
        { k: 'synth', title: 'Sort the notes into themes', s: 20, d: 24, after: ['interviews'] },
        { k: 'share', title: 'Share findings and next steps', s: 24, d: 27, after: ['synth'] },
      ] },
    ],
  },
];

export const builtIn = (id) => BUILT_IN.find((t) => t.id === id) || null;

/** The last day a template's tasks reach (its length in days from Day 0). */
export function spanOf(tpl) {
  let max = 0;
  for (const s of tpl.sections || []) for (const t of s.tasks || []) max = Math.max(max, t.d ?? 0, t.s ?? 0, t.p ?? 0);
  return max;
}
