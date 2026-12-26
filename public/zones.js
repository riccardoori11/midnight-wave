// Shared by the browser (window.MW) and the server (require): time zones in the
// order midnight reaches them, as [UTC offset in minutes, places].
(function (root) {
  const YEAR = 2027;
  const ZONES = [
    [840, 'Kiritimati'], [825, 'Chatham Islands'], [780, 'Auckland · Tonga · Samoa'], [720, 'Fiji · Kamchatka'],
    [660, 'Sydney · Melbourne · Solomon Is.'], [630, 'Adelaide'], [600, 'Brisbane · Guam · Vladivostok'], [570, 'Darwin'],
    [540, 'Tokyo · Seoul'], [480, 'Beijing · Singapore · Perth · Manila'], [420, 'Bangkok · Jakarta · Hanoi'],
    [390, 'Yangon'], [360, 'Dhaka · Bishkek'], [345, 'Kathmandu'], [330, 'India · Sri Lanka'],
    [300, 'Karachi · Tashkent · Almaty'], [270, 'Kabul'], [240, 'Dubai · Baku · Tbilisi'], [210, 'Tehran'],
    [180, 'Moscow · Istanbul · Nairobi · Riyadh'], [120, 'Cairo · Athens · Kyiv · Johannesburg'],
    [60, 'Paris · Berlin · Rome · Lagos'], [0, 'London · Lisbon · Dakar · Accra'], [-60, 'Azores · Cape Verde'],
    [-120, 'Nuuk · South Georgia'], [-180, 'São Paulo · Buenos Aires · Santiago'], [-210, "St. John's"],
    [-240, 'Halifax · Caracas · Santo Domingo'], [-300, 'New York · Toronto · Bogotá · Lima'],
    [-360, 'Chicago · Mexico City'], [-420, 'Denver · Phoenix'], [-480, 'Los Angeles · Vancouver'],
    [-540, 'Anchorage'], [-570, 'Marquesas'], [-600, 'Honolulu · Tahiti'], [-660, 'Pago Pago · Niue'], [-720, 'Baker Island'],
  ];
  // Until the first real midnight, everyone online shares a practice countdown every 10 minutes.
  // Returns the time of the next one after t, or null once the real thing is close.
  const PRACTICE_MS = 10 * 60000;
  const FIRST_MIDNIGHT = Date.UTC(YEAR, 0, 1) - ZONES[0][0] * 60000;
  function practiceAt(t) {
    const next = (Math.floor(t / PRACTICE_MS) + 1) * PRACTICE_MS;
    return next < FIRST_MIDNIGHT ? next : null;
  }
  const api = { YEAR, ZONES, practiceAt };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.MW = api;
})(this);
