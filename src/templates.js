// Project templates. Three built in (written with the marketing team's common work in mind), plus any project a
// workspace saves as a template ("Save as template"). Due dates are days relative to the project's start date
// (`d`), so a template lands on real dates when it is used. Sections become board columns when board_by = 'section'.
//
// Built-in templates hold structure only (sections, task names, rough timing). They make no claims and contain no
// statistics; teams edit them to fit.

export const BUILT_IN = [
  {
    id: 'campaign',
    name: 'Campaign launch',
    about: 'Plan, make, review and launch a campaign, then look at how it did.',
    board_by: 'section',
    sections: [
      { name: 'Plan', tasks: [
        { title: 'Write the campaign brief', d: 2, checklist: ['Goal and audience', 'Key message', 'Channels', 'Budget', 'Success measures'] },
        { title: 'Agree the brief with stakeholders', d: 4 },
        { title: 'Set the launch date', d: 4 },
      ] },
      { name: 'Create', tasks: [
        { title: 'Write the copy', d: 9 },
        { title: 'Design the creative', d: 11 },
        { title: 'Build the landing page', d: 12 },
      ] },
      { name: 'Review', tasks: [
        { title: 'Review copy and creative', d: 13 },
        { title: 'Legal and brand check', d: 14 },
      ] },
      { name: 'Launch', tasks: [
        { title: 'Schedule the posts and emails', d: 15 },
        { title: 'Launch', d: 16, priority: 'high' },
      ] },
      { name: 'Measure', tasks: [
        { title: 'Share first-week results', d: 23 },
        { title: 'Write what we learned', d: 30 },
      ] },
    ],
  },
  {
    id: 'event',
    name: 'Event',
    about: 'Everything before, during and after an event or trade show.',
    board_by: 'section',
    sections: [
      { name: 'Before', tasks: [
        { title: 'Confirm the venue and dates', d: 1, priority: 'high' },
        { title: 'Book travel and hotels', d: 7 },
        { title: 'Order the booth and print', d: 14, checklist: ['Booth graphics', 'Banners', 'Handouts', 'Business cards'] },
        { title: 'Plan the invitations', d: 14 },
        { title: 'Ship materials', d: 21 },
      ] },
      { name: 'At the event', tasks: [
        { title: 'Set up the booth', d: 28 },
        { title: 'Collect leads', d: 29 },
      ] },
      { name: 'After', tasks: [
        { title: 'Send follow-ups to leads', d: 32 },
        { title: 'Share photos and a recap', d: 33 },
        { title: 'Note what to change next time', d: 35 },
      ] },
    ],
  },
  {
    id: 'content',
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
];

export const builtIn = (id) => BUILT_IN.find((t) => t.id === id) || null;
