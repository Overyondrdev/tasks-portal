// The fictional people who exist on STAGING only (and in local development): the staging reset (src/staging.js) gives
// them these roles in the sample "Marketing" workspace, the test sign-in accepts only them, and the end-to-end tests
// (e2e/) act as them. They are not real people and have no Google accounts, so they can never sign in to the live site.
// Plain JS so the Node scripts can import it too.

/**
 * app: the role in the whole app (owner | admin | null); ws: the role in the sample Marketing workspace (null: not a
 * member; Sam only follows the project made from his request, as a viewer).
 * The last five are the owner's ROLE BAR people (src/staging-roles.js). Four of them are the same fictional people as in
 * the Marketing Requests twin (Lee, Dana, Casey, Sam), so a request submitted and approved there lands here with the
 * same people; Mira is Tasks' own.
 * @type {Record<string, { email: string, name: string, title: string, app: 'owner' | 'admin' | null, ws: 'owner' | 'admin' | 'member' | 'guest' | null }>}
 */
export const TEST_PEOPLE = {
  owner: { email: 'olive.owner@overyondr.com', name: 'Olive Owner', title: 'Head of Marketing', app: 'owner', ws: 'owner' },
  admin: { email: 'ari.admin@overyondr.com', name: 'Ari Admin', title: 'Marketing Operations', app: null, ws: 'admin' },
  member: { email: 'mo.member@overyondr.com', name: 'Mo Member', title: 'Content Lead', app: null, ws: 'member' },
  maker: { email: 'mae.maker@overyondr.com', name: 'Mae Maker', title: 'Designer', app: null, ws: 'member' },
  guest: { email: 'gil.guest@overyondr.com', name: 'Gil Guest', title: 'Sales (guest)', app: null, ws: 'guest' },
  lead: { email: 'lee.lead@overyondr.com', name: 'Lee Lead', title: 'Marketing Lead', app: null, ws: 'owner' },
  designer: { email: 'dana.designer@overyondr.com', name: 'Dana Designer', title: 'Senior Designer', app: null, ws: 'member' },
  copywriter: { email: 'casey.copy@overyondr.com', name: 'Casey Copy', title: 'Copywriter', app: null, ws: 'member' },
  requester: { email: 'sam.requester@overyondr.com', name: 'Sam Requester', title: 'Account Executive (Sales)', app: null, ws: null },
  manager: { email: 'mira.manager@overyondr.com', name: 'Mira Manager', title: 'Marketing Director', app: 'admin', ws: 'admin' },
};

export const TEST_EMAILS = Object.values(TEST_PEOPLE).map((p) => p.email);
export const testPerson = (email) => Object.values(TEST_PEOPLE).find((p) => p.email === email) || null;
