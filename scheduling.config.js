// Online scheduling settings for Cross + Compass, PLC.
//
// This is the one file to edit when office hours, consultation length or
// holidays change. All times are in the office time zone below.
// After editing, redeploy (or restart `npm run dev`) for changes to apply.

export default {
  // Office time zone. Petoskey is on Eastern Time.
  timeZone: 'America/Detroit',
  timeZoneLabel: 'Eastern Time',

  // How long a consultation lasts, in minutes.
  durationMinutes: 60,

  // How often a consultation may start. 30 = on the hour and half hour.
  slotStepMinutes: 30,

  // Minutes kept clear before and after anything already on the calendar.
  bufferMinutes: 15,

  // Nobody can book sooner than this many hours from now.
  minimumNoticeHours: 24,

  // How many weeks of availability to show at once.
  weeksShown: 4,

  // Weekly consultation hours (24-hour "HH:MM"). Several ranges per day are
  // allowed, e.g. a lunch break. An empty list means no consultations that day.
  weeklyHours: {
    monday: [['09:00', '12:00'], ['13:00', '17:00']],
    tuesday: [['09:00', '12:00'], ['13:00', '17:00']],
    wednesday: [['09:00', '12:00'], ['13:00', '17:00']],
    thursday: [['09:00', '12:00'], ['13:00', '17:00']],
    friday: [['09:00', '12:00'], ['13:00', '17:00']],
    saturday: [],
    sunday: [],
  },

  // Days with no consultations (holidays, vacation, court days): 'YYYY-MM-DD'.
  // Anything marked "busy" on the Google Calendar is already excluded, so this
  // list is only for days you want closed even when the calendar is empty.
  closedDates: [
    '2026-12-24',
    '2026-12-25',
    '2026-12-31',
    '2027-01-01',
  ],

  // Ways a client can meet. Remove an entry to stop offering it.
  // "video" creates a Google Meet link on the calendar invitation.
  meetingTypes: [
    { id: 'office', label: 'In person', detail: 'At our Petoskey office' },
    { id: 'phone', label: 'Phone call', detail: 'We call the number you provide' },
    { id: 'video', label: 'Video call', detail: 'Google Meet link in your invitation' },
  ],

  // The "How can we help?" choices (kept identical to the original site form).
  topics: ['Estate Planning', 'Probate & Estate Administration', 'Real Estate', 'Other'],

  office: {
    name: 'Cross + Compass, PLC',
    street: '2206 Mitchell Park Drive, Unit #10',
    city: 'Petoskey',
    region: 'MI',
    postalCode: '49770',
    phone: '(231) 373-5245',
    email: 'steve@crosscompasslaw.com',
    website: 'https://www.crosscompasslaw.com',
  },
};
