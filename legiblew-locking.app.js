/**
 * Bangle.js 2 Calorie Watchface - Advanced Fitness & Utilities
 * Features:
 * - 3-Day Rolling Net (Intake - Burn)
 * - KM/Step Toggle (Tapped on Steps quadrant)
 * - Dynamic AM/PM (Stays close for 3-digit time, shifts right for 4-digit)
 * - Multi-state Timer & Stopwatch with Laps
 * - Battery Life Estimation (Based on 7-day average)
 */

const storage = require("Storage");

// --- CONFIGURATION ---
const SETTINGS_FILE = "daily_goal.json";
const WATER_GOAL_DEFAULT = 10;
const CAL_PER_STEP = 0.04;
const BMR_DAILY = 1984;
const STRIDE_KM = 0.000748; // Based on 5'11" height
const ROLLING_DAYS = 3;

// --- COLORS ---
const COLORS = {
  GREEN: [0, 0.5, 0],
  BLUE: [0, 0, 0.7],
  ORANGE: [0.8, 0.4, 0],
  RED: [0.8, 0, 0],
  PURPLE: [0.5, 0, 0.5],
  YELLOW: [1, 1, 0],
  BLACK: [0, 0, 0],
  WHITE: [1, 1, 1],
  GRAY: [0.3, 0.3, 0.3],
};

// --- COLOR PAIRS: maps background color name -> foreground color to use ---
// Edit the foreground values here to tweak text readability on the watch.
const COLOR_PAIRS = {
  GREEN: COLORS.WHITE,
  BLUE: COLORS.WHITE,
  BLACK: COLORS.WHITE,
  PURPLE: COLORS.WHITE,
  RED: COLORS.WHITE,
  YELLOW: COLORS.BLACK,
  ORANGE: COLORS.BLACK,
  GRAY: COLORS.WHITE,
  WHITE: COLORS.BLACK,
};

// --- STATE & PERSISTENCE ---
let appData = storage.readJSON(SETTINGS_FILE, true) || {
  history: [],
  water: 0,
  lastWaterDate: "",
};
let batteryHistory = [];
let lastBatteryUpdateTime = Date.now();
let displayedBatteryPercentage = E.getBattery(); // Initialize with current value
let batteryInterval = null; // Interval ID for battery updates
let intakePrompted = false;
let isCharging = false; // Tracks if the watch is currently charging
let chargeStartTime = 0; // Timestamp when charging started
let initialChargePercentage = 0; // Battery percentage when charging started
let chargeEndTime = 0; // Timestamp when charging ended
let finalChargePercentage = 0; // Battery percentage when charging ended
let showChargeSummary = false; // Flag to display the charge summary screen
let chargeSummaryTimeoutId = null; // Timeout ID for hiding the summary screen

function updateSmoothedBattery() {
  const currentBattery = E.getBattery();
  batteryHistory.push(currentBattery);

  // Keep only the last 10 seconds of data (10 entries for 1-second interval)
  if (batteryHistory.length > 10) {
    batteryHistory.shift();
  }

  // Calculate the average
  const sum = batteryHistory.reduce((acc, val) => acc + val, 0);
  const averageBattery = sum / batteryHistory.length;

  // Update displayed percentage only every 10 seconds
  if (Date.now() - lastBatteryUpdateTime >= 10000) {
    const oldDisplayedBatteryPercentage = displayedBatteryPercentage;
    displayedBatteryPercentage = Math.round(averageBattery);
    lastBatteryUpdateTime = Date.now();

    // Buzz for half a second if charging and battery percentage increased
    if (
      isCharging &&
      displayedBatteryPercentage > oldDisplayedBatteryPercentage &&
      oldDisplayedBatteryPercentage !== -1
    ) {
      Bangle.buzz(250); // Quarter-second buzz
    }

    render(); // Call render to refresh the watch face with the new battery percentage
  }
}
let lastMenuClose = 0;
let displayMode = 0; // 0=steps, 1=km, 2=mu (marathon units)
let lastMUDisplay = ""; // Track previous MU display to detect exact fraction achievements

// UI State
let uiMode = "watchface"; // 'watchface', 'calorie_grid', 'calorie_edit'
let editingDayIndex = -1; // Which day in history we're editing
let editValue = 0; // Current value being edited
let editDigitPos = 0; // Which digit (0=thousands, 1=hundreds, 2=tens, 3=ones)

// Timer State
let timerState = "off"; // off, running, paused, elapsed
let timerStart = 0;
let timerDuration = 0;
let timerInterval = null;
let isAddMode = false;
let addModeTimeout = 0;
let replaceNext = false;
let lastBuzzSec = 0;
let timerDelayUntil = 0;
let timerLocked = false;
let timerDelayStartedAt = 0;
// Stopwatch State
let swState = "off"; // off, running, paused
let swStart = 0;
let swElapsed = 0;
let swLastInteraction = 0;
let swInterval = null;
let showControls = false;
let controlsTimeout = null;

// Laps State
let laps = [];
let lapDisplay = null;
let lapTimeout = null;

const sw = g.getWidth();
const sh = g.getHeight();
const timeT = 52;
const timeB = sh - 58;

// --- UTILS ---

function getDayString(d) {
  return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
}

function getShortDateString(dateStr) {
  const parts = dateStr.split("-");
  return parts[1] + "/" + parts[2]; // MM/DD
}

// Sets the foreground color for the given background color name.
// bgName must be a key in COLOR_PAIRS (e.g. "BLUE", "RED", etc.)
function setTextColor(bgName) {
  const fg = COLOR_PAIRS[bgName];
  g.setColor(fg[0], fg[1], fg[2]);
}

function getRollingStats() {
  const todayStr = getDayString(new Date());
  const healthRaw = typeof Bangle.getHealthStatus === "function"
    ? Bangle.getHealthStatus("day")
    : null;
  const health = healthRaw || { steps: 0 };


  let history = appData.history || [];
  let todayEntry = history.find((e) => e.date === todayStr);

  if (!todayEntry) {
    todayEntry = {
      date: todayStr,
      cals: BMR_DAILY,
      steps: health.steps,
      manual: false,
    };
    history.push(todayEntry);
  } else {
    todayEntry.steps = health.steps;
  }

  // Reset water if it's a new day
  if (appData.lastWaterDate !== todayStr) {
    appData.water = 0;
    appData.lastWaterDate = todayStr;
    saveData();
  }

  history.sort((a, b) => new Date(a.date) - new Date(b.date));
  if (history.length > ROLLING_DAYS) {
    history = history.slice(-ROLLING_DAYS);
  }
  appData.history = history;

  let totalNet = 0;
  history.forEach((day) => {
    let burnt = BMR_DAILY + day.steps * CAL_PER_STEP;
    totalNet += day.cals - burnt;
  });

  return {
    totalNet: Math.round(totalNet),
    todayManual: todayEntry.manual,
    todayActiveBurn: Math.round(health.steps * CAL_PER_STEP),
    todaySteps: health.steps,
  };
}

function formatTime(ms, showTenths) {
  let isNeg = ms < 0;
  let absMs = Math.abs(ms);
  let s = Math.floor(absMs / 1000);
  let m = Math.floor(s / 60);
  s %= 60;
  let res = (isNeg ? "-" : "") + m + ":" + (s < 10 ? "0" + s : s);
  if (showTenths) {
    let t = Math.floor((absMs % 1000) / 100);
    res += "." + t;
  }
  return res;
}

function saveData() {
  storage.writeJSON(SETTINGS_FILE, appData);
}

function drawIcons(x, y, type) {
  if (type === "play") {
    g.fillPoly([x - 8, y - 10, x - 8, y + 10, x + 10, y], true);
  } else if (type === "pause") {
    g.fillRect(x - 8, y - 10, x - 2, y + 10);
    g.fillRect(x + 2, y - 10, x + 8, y + 10);
  } else if (type === "reset") {
    g.fillPoly([x + 8, y - 10, x + 8, y + 10, x - 10, y], true);
  }
}

function getDigit(num, pos) {
  // pos: 0=thousands, 1=hundreds, 2=tens, 3=ones
  const str = num.toString().padStart(4, "0");
  return parseInt(str[pos]);
}

function setDigit(num, pos, digit) {
  const str = num.toString().padStart(4, "0");
  const arr = str.split("");
  arr[pos] = digit.toString();
  return parseInt(arr.join(""));
}

// --- MARATHON UNITS LOGIC ---
const MARATHON_KM = 42.195;

// Generate all reduced fractions from 1/9 to 9/9 and sort by value
function getMarathonFractions() {
  const fractions = [];
  for (let denom = 9; denom >= 1; denom--) {
    for (let numer = 1; numer <= denom; numer++) {
      // Check if fraction is in lowest terms (GCD = 1)
      let gcd = (a, b) => (b === 0 ? a : gcd(b, a % b));
      if (gcd(numer, denom) === 1) {
        fractions.push({
          n: numer,
          d: denom,
          km: (numer / denom) * MARATHON_KM,
        });
      }
    }
  }
  // Sort by km value
  fractions.sort((a, b) => a.km - b.km);
  return fractions;
}

const MARATHON_FRACTIONS = getMarathonFractions();

function formatMarathonUnits(km) {
  if (km === 0) return "0";

  // Find the two fractions we're between
  let lowerIdx = -1;
  let upperIdx = 0;

  for (let i = 0; i < MARATHON_FRACTIONS.length; i++) {
    if (km >= MARATHON_FRACTIONS[i].km) {
      lowerIdx = i;
    } else {
      upperIdx = i;
      break;
    }
  }

  // If we're past the last fraction (full marathon or more)
  if (lowerIdx === MARATHON_FRACTIONS.length - 1) {
    const frac = MARATHON_FRACTIONS[lowerIdx];
    return frac.n + "/" + frac.d;
  }

  // If we're before the first fraction
  if (lowerIdx === -1) {
    const frac = MARATHON_FRACTIONS[0];
    const distToNext = frac.km - km;
    const threshold = frac.km * 0.05; // 5% threshold
    if (distToNext < threshold) {
      return "<" + frac.n + "/" + frac.d;
    }
    return frac.n + "/" + frac.d + "-";
  }

  const lower = MARATHON_FRACTIONS[lowerIdx];
  const upper = MARATHON_FRACTIONS[upperIdx];

  const distFromLower = km - lower.km;
  const distToUpper = upper.km - km;
  const totalDist = upper.km - lower.km;

  // 5% threshold on each side
  const threshold = totalDist * 0.05;

  // Exactly on lower milestone
  if (distFromLower < 0.001) {
    return lower.n + "/" + lower.d;
  }

  // Close to lower (just passed it)
  if (distFromLower < threshold) {
    return lower.n + "/" + lower.d + "+";
  }

  // Close to upper (approaching it)
  if (distToUpper < threshold) {
    return "<" + upper.n + "/" + upper.d;
  }

  // In between - show upper with minus
  return upper.n + "/" + upper.d + "-";
}

// --- LOGIC ---

function setupUI() {
  Bangle.setUI(
    {
      mode: "clock",
      remove: () => {
        if (timerInterval) clearInterval(timerInterval);
        if (swInterval) clearInterval(swInterval);
        if (batteryInterval) clearInterval(batteryInterval); // Clear battery update interval
        saveData();
      },
    },
    (n) => {
      if (n === 1) {
      timerLocked = false;
      if (Bangle.isLCDOn()) {
          if (timerState === "elapsed") {
            timerState = "off";
            timerDuration = 0;
            lastBuzzSec = 0;
            if (timerInterval) clearInterval(timerInterval);
            timerInterval = null;
            render();
          } else {
            load();
          }
        } else {
          Bangle.setLCDPower(1);
          render();
        }
      }
    },
  );

  Bangle.on("charging", (charging) => {
    isCharging = charging; // Update global charging state
    if (charging) {
      // Charging started
      if (chargeSummaryTimeoutId) {
        clearTimeout(chargeSummaryTimeoutId);
        chargeSummaryTimeoutId = null;
      }
      showChargeSummary = false; // Ensure summary is hidden when charging starts
      chargeStartTime = Date.now();
      initialChargePercentage = displayedBatteryPercentage;
      Bangle.buzz(1500); // Buzz for 2 seconds when charging starts
    } else {
      // Charging ended
      chargeEndTime = Date.now();
      finalChargePercentage = displayedBatteryPercentage;
      showChargeSummary = true;
      if (chargeSummaryTimeoutId) {
        clearTimeout(chargeSummaryTimeoutId); // Clear any existing timeout before setting a new one
      }
      chargeSummaryTimeoutId = setTimeout(() => {
        showChargeSummary = false;
        chargeSummaryTimeoutId = null;
        render(); // Re-render to show normal watchface
      }, 10000); // Show for 10 seconds
      render(); // Immediately render to show the summary
    }
  });

  // Start battery update interval
  batteryInterval = setInterval(updateSmoothedBattery, 1000);
}

function showCalorieGrid() {
  uiMode = "calorie_grid";
  intakePrompted = true; // Prevent normal touch handling
  render();
}

function showCalorieEdit(dayIndex) {
  uiMode = "calorie_edit";
  editingDayIndex = dayIndex;
  editValue = appData.history[dayIndex].cals;
  editDigitPos = 0;
  render();
}

function saveCalorieEdit() {
  appData.history[editingDayIndex].cals = editValue;
  appData.history[editingDayIndex].manual = true;
  saveData();
  uiMode = "calorie_grid";
  render();
}

function exitCalorieUI() {
  uiMode = "watchface";
  intakePrompted = false;
  lastMenuClose = Date.now();
  render();
}

function updateSW() {
  if (swState === "running") render();
}

function updateTimer() {
  if (timerState === "running" || timerState === "elapsed") {
    const now = Date.now();

    if (isAddMode && addModeTimeout > 0 && now >= addModeTimeout) {
      isAddMode = false;
      addModeTimeout = 0;
    }

    if (now < timerDelayUntil) {
      render();
      return;
    }

    const rem = timerStart + timerDuration - now;
    const secCount = Math.floor(rem / 1000);

    if (rem <= 0) {
      if (timerState === "running") {
        timerState = "elapsed";
      }

      if (secCount !== lastBuzzSec) {
        lastBuzzSec = secCount;
        const absSec = Math.abs(secCount);
        if (absSec <= 5 || absSec % 5 === 0) {
          Bangle.setLCDPower(1); // Wake the screen
          Bangle.setLocked(false); // Unlock the UI to make it interactive
          Bangle.buzz(250);
          isAddMode = true; // Show add time areas
          addModeTimeout = Date.now() + 10000; // Keep add time areas visible for 10 seconds
          render(); // Immediately update the display
        }
      }
    }
    render();
  }
}

function addTimerTime(ms, shouldReplace) {
  const now = Date.now();

  let currentRem = 0;
  if (timerState !== "off" && timerState !== "elapsed") {
    if (now < timerDelayUntil) {
      currentRem = timerDuration;
    } else {
      currentRem = timerStart + timerDuration - now;
    }
  }

  if (shouldReplace || timerState === "off" || timerState === "elapsed") {
    timerDuration = ms;
  } else {
    timerDuration = currentRem + ms;
  }

  timerStart = now + 5000;
  timerDelayUntil = now + 5000;

  isAddMode = true;
  addModeTimeout = now + 10000; // Keep add time areas visible for 10 seconds
  timerDelayStartedAt = now; // Record when the delay started for animation
  if (timerState !== "running") {
    timerState = "running";
    if (timerInterval) clearInterval(timerInterval);
    timerInterval = setInterval(updateTimer, 1000);
  }

  render();
}

// --- RENDER ---

function renderCalorieGrid() {
  g.clear();
  g.setColor(1, 1, 1);
  g.setFont("Vector", 18).setFontAlign(0, -1);
  g.drawString("Calorie History", sw / 2, 10);

  const colWidth = sw / 3;
  const history = appData.history;

  // Ensure we have 3 days
  while (history.length < ROLLING_DAYS) {
    const lastDate =
      history.length > 0
        ? new Date(history[history.length - 1].date)
        : new Date();
    lastDate.setDate(lastDate.getDate() - 1);
    history.push({
      date: getDayString(lastDate),
      cals: BMR_DAILY,
      steps: 0,
      manual: false,
    });
  }

  for (let i = 0; i < ROLLING_DAYS; i++) {
    const x = colWidth * i + colWidth / 2;
    const day = history[i];

    // Draw column divider
    if (i > 0) {
      g.setColor(0.5, 0.5, 0.5);
      g.drawLine(colWidth * i, 40, colWidth * i, sh - 50);
    }

    // Date
    g.setColor(0, 0, 0);
    g.setFont("Vector", 16).setFontAlign(0, 0);
    g.drawString(getShortDateString(day.date), x, 60);

    // Calories
    g.setColor(0, 0, 0);
    g.setFont("Vector", 22);
    g.drawString(day.cals, x, sh / 2);

    // Edit button
    g.setColor(COLORS.BLUE[0], COLORS.BLUE[1], COLORS.BLUE[2]);
    g.fillRect(colWidth * i + 10, sh - 45, colWidth * (i + 1) - 10, sh - 10);
    setTextColor("BLUE");
    g.setFont("Vector", 14).setFontAlign(0, 0);
    g.drawString("EDIT", x, sh - 28);
  }
}

function renderCalorieEdit() {
  g.clear();
  g.setColor(1, 1, 1);

  // Title
  g.setFont("Vector", 16).setFontAlign(0, -1);
  const dateStr = getShortDateString(appData.history[editingDayIndex].date);
  g.drawString("Edit: " + dateStr, sw / 2, 10);

  // Draw the number with digits
  const valStr = editValue.toString().padStart(4, "0");
  const digitWidth = 40;
  const startX = (sw - digitWidth * 4) / 2;
  const digitY = sh / 2;

  g.setFont("Vector", 40).setFontAlign(0, 0);

  for (let i = 0; i < 4; i++) {
    const x = startX + i * digitWidth + digitWidth / 2;

    if (i === editDigitPos) {
      g.setColor(0, 1, 1);
      g.fillRect(
        startX + i * digitWidth,
        digitY - 30,
        startX + (i + 1) * digitWidth,
        digitY + 30,
      );

      // Draw arrows above and below selected digit
      g.setColor(0, 0, 0);
      g.fillPoly(
        [x, digitY - 50, x - 10, digitY - 40, x + 10, digitY - 40],
        true,
      );
      g.fillPoly(
        [x, digitY + 50, x - 10, digitY + 40, x + 10, digitY + 40],
        true,
      );

      // White text on cyan background
      g.setColor(1, 1, 1);
      g.drawString(valStr[i], x, digitY);
    } else {
      g.setColor(0, 0, 0);
      g.drawString(valStr[i], x, digitY);
    }
  }

  // Instructions
  g.setColor(0, 0, 0);
  g.setFont("Vector", 12).setFontAlign(0, -1);
  g.drawString("Swipe L/R to move", sw / 2, sh - 40);
  g.drawString("Swipe U/D to change", sw / 2, sh - 25);
  g.drawString("Tap number to save", sw / 2, sh - 10);
}

function render() {
  if (uiMode === "calorie_grid") {
    renderCalorieGrid();
    return;
  }

  if (uiMode === "calorie_edit") {
    renderCalorieEdit();
    return;
  }

  if (showChargeSummary) {
    g.clear();
    g.setColor(COLORS.WHITE[0], COLORS.WHITE[1], COLORS.WHITE[2]).fillRect(
      0,
      0,
      sw,
      sh,
    ); // White background
    setTextColor("WHITE"); // Should result in black text (from COLOR_PAIRS)
    g.setFont("Vector", 18).setFontAlign(0, 0);

    // Title
    g.drawString("CHARGE SUMMARY", sw / 2, sh / 2 - 40);

    // Calculate percentage gained
    const percentageGained = finalChargePercentage - initialChargePercentage;
    g.drawString(`Charged: ${percentageGained}%`, sw / 2, sh / 2);

    // Calculate duration
    const durationMs = chargeEndTime - chargeStartTime;
    const totalSeconds = Math.round(durationMs / 1000);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    let durationStr = "";
    if (hours > 0) durationStr += `${hours}h `;
    if (minutes > 0 || hours > 0) durationStr += `${minutes}m `;
    durationStr += `${seconds}s`;

    g.drawString(`Duration: ${durationStr.trim()}`, sw / 2, sh / 2 + 40);

    return; // Exit render if summary is displayed
  }

  // Normal watchface rendering
  const now = new Date();
  const stats = getRollingStats();

  g.clear();

  // TOP BAR RENDER
  g.setColor(COLORS.GRAY[0], COLORS.GRAY[1], COLORS.GRAY[2])
    .drawLine(0, timeT, sw, timeT)
    .drawLine(sw / 2, 0, sw / 2, timeT);

  // --- TOP LEFT: Date or Timer ---
  if (timerState !== "off") {
    const isDelaying = Date.now() < timerDelayUntil;
    const rem = isDelaying
      ? timerDuration
      : timerStart + timerDuration - Date.now();

    // Pick background color name based on timer state
    let bgName;
    if (timerState === "elapsed") {
      bgName = "BLACK";
    } else {
      const secs = rem / 1000;
      if (secs <= 10) bgName = "RED";
      else if (secs <= 30) bgName = "YELLOW";
      else bgName = "GREEN";
    }

    const bg = COLORS[bgName];
    g.setColor(bg[0], bg[1], bg[2]).fillRect(0, 0, sw / 2 - 1, timeT - 1);

    // Elapsed state: black bg, RED text (special case â>>= not a bg lookup)
    if (timerState === "elapsed") {
      g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]);
    } else {
      setTextColor(bgName);
    }

    g.setFont("Vector", 14)
      .setFontAlign(0, 0)
      .drawString(
        now.toString().split(" ")[0] +
          " " +
          (now.getMonth() + 1) +
          "/" +
          now.getDate(),
        sw / 4,
        14,
      );

    // Re-apply text color before drawing timer value (setFont doesn't reset color,
    // but drawString above may have been fine â>>= kept explicit for clarity)
    if (timerState === "elapsed") {
      g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]);
    } else {
      setTextColor(bgName);
    }
    g.setFont("Vector", 24).drawString(formatTime(rem, false), sw / 4, 36);

    // ADDED: Moving black bar animation during the 5-second delay
    if (isDelaying && timerDelayStartedAt > 0) {
      const currentTime = Date.now();
      const delayDuration = 5000; // The 5-second pre-countdown delay
      // Calculate progress from 0 (start of delay) to 1 (end of delay)
      const progress = Math.min(
        1,
        Math.max(0, (currentTime - timerDelayStartedAt) / delayDuration),
      );

      const timerAreaRightX = sw / 2 - 1; // Rightmost X-coordinate of the timer area (inclusive)
      const timerAreaTotalWidth = sw / 2; // Total pixel width of the timer area (from 0 to sw/2-1)

      // Calculate the left X-coordinate of the black bar
      // It starts at 0 and moves right as progress increases (from right to left fill)
      const barLeftX = timerAreaTotalWidth * progress;

      g.setColor(COLORS.BLACK[0], COLORS.BLACK[1], COLORS.BLACK[2]); // Black bar
      // Draw at the bottom 5 pixels of the timer's top-left quadrant
      // from barLeftX to the right edge of the timer area
      g.fillRect(barLeftX, timeT - 5, timerAreaRightX, timeT - 1);
    }
  } else {
    // Normal date display
    g.setColor(COLORS.BLUE[0], COLORS.BLUE[1], COLORS.BLUE[2]).fillRect(
      0,
      0,
      sw / 2 - 1,
      timeT - 1,
    );
    setTextColor("BLUE");
    g.setFont("Vector", 18)
      .setFontAlign(0, 0)
      .drawString(now.toString().split(" ")[0], sw / 4, 14);
    g.setFont("Vector", 22).drawString(
      now.getMonth() + 1 + "/" + now.getDate(),
      sw / 4,
      36,
    );
  }

  // --- TOP RIGHT: Battery / Stopwatch / Timer add-mode ---
  const bat = displayedBatteryPercentage;

  if (timerState !== "off" && isAddMode) {
    // Timer add-mode indicator
    g.setColor(COLORS.PURPLE[0], COLORS.PURPLE[1], COLORS.PURPLE[2]).fillRect(
      sw / 2 + 1,
      0,
      sw,
      timeT - 1,
    );
    setTextColor("PURPLE");
    g.setFont("Vector", 24)
      .setFontAlign(0, 0)
      .drawString("+5", sw * 0.75, 14);
    g.setFont("6x8", 1).drawString("MINUTES", sw * 0.75, 36);
  } else if (swState !== "off") {
    // Stopwatch display
    const elapsed =
      swState === "running" ? swElapsed + (Date.now() - swStart) : swElapsed;
    const idleTime = Date.now() - swLastInteraction;
    const isZZZ = swState === "running" && idleTime > 180000;

    let bgName;
    if (isZZZ) bgName = "BLACK";
    else if (elapsed < 60000) bgName = "GREEN";
    else if (elapsed < 120000) bgName = "BLUE";
    else if (elapsed < 180000) bgName = "RED";
    else bgName = "BLACK";

    const bg = COLORS[bgName];
    g.setColor(bg[0], bg[1], bg[2]).fillRect(sw / 2 + 1, 0, sw, timeT - 1);
    setTextColor(bgName);

    if (isZZZ) {
      // Battery percentage on top
      g.setFont("Vector", 16)
        .setFontAlign(0, 0)
        .drawString(displayedBatteryPercentage + "%", sw * 0.75, 14);

      // "zzz4mzzz" or "zz12mzz" layout
      const minutes = Math.floor(elapsed / 60000);
      const minutesStr = minutes.toString();
      const zzzStr = minutes >= 10 ? "zz" : "zzz";

      g.setFont("Vector", 14);
      const textWidth_zzz = g.stringWidth(zzzStr);
      g.setFont("Vector", 24);
      const textWidth_minutes = g.stringWidth(minutesStr);
      g.setFont("Vector", 24);
      const textWidth_m = g.stringWidth("m");
      g.setFont("Vector", 14);
      const textWidth_zzz2 = g.stringWidth(zzzStr);

      const totalCombinedWidth =
        textWidth_zzz + textWidth_minutes + textWidth_m + textWidth_zzz2;
      let currentX = sw * 0.75 - totalCombinedWidth / 2;

      setTextColor(bgName); // re-apply after stringWidth calls

      // Draw "zzz" or "zz"
      g.setFont("Vector", 14)
        .setFontAlign(-1, 0)
        .drawString(zzzStr, currentX, 36);
      currentX += textWidth_zzz;

      // Draw minutes (larger)
      g.setFont("Vector", 24)
        .setFontAlign(-1, 0)
        .drawString(minutesStr, currentX, 36);
      currentX += textWidth_minutes;

      // Draw "m" (same size as minutes)
      g.setFont("Vector", 24).setFontAlign(-1, 0).drawString("m", currentX, 36);
      currentX += textWidth_m;

      // Draw "zzz" or "zz"
      g.setFont("Vector", 14)
        .setFontAlign(-1, 0)
        .drawString(zzzStr, currentX, 36);
    } else {
      g.setFont("Vector", 16)
        .setFontAlign(0, 0)
        .drawString(displayedBatteryPercentage + "%", sw * 0.75, 14);
      g.setFont("Vector", 24).drawString(
        formatTime(elapsed, elapsed < 600000),
        sw * 0.75,
        36,
      );
    }
  } else {
    // Idle battery display
    const hoursLeft = Math.floor(168 * (displayedBatteryPercentage / 100));
    const daysLeft = (hoursLeft / 24).toFixed(1);
    const bgName = displayedBatteryPercentage > 20 ? "GREEN" : "RED";
    const bg = COLORS[bgName];
    g.setColor(bg[0], bg[1], bg[2]).fillRect(sw / 2 + 1, 0, sw, timeT - 1);
    setTextColor(bgName);
    g.setFont("Vector", 22)
      .setFontAlign(0, 0)
      .drawString(displayedBatteryPercentage + "%", sw * 0.75, 14);
    g.setFont("Vector", 14).drawString(daysLeft + " DAYS", sw * 0.75, 36);
  }

  // --- MIDDLE: Clock or Lap Display ---

  if (lapDisplay) {
    g.setColor(0, 0, 0).setFont("6x8", 2).setFontAlign(-1, -1);
    lapDisplay.forEach((l, i) => g.drawString(l, 10, timeT + 12 + i * 22));
  } else {
    const hours = now.getHours();
    const m = now.getMinutes().toString().padStart(2, "0");
    const displayH = hours % 12 || 12;
    const ampm = hours >= 12 ? "P" : "A";
    const isFourDigit = displayH >= 10;

    g.setColor(0, 0, 0).setFont("Vector", 60).setFontAlign(0, 0);
    const clockX = isFourDigit ? sw / 2 - 12 : sw / 2 - 8;
    g.drawString(displayH + ":" + m, clockX, (timeT + timeB) / 2);

    g.setFont("Vector", 24);
    if (isFourDigit) {
      g.setFontAlign(1, 0).drawString(ampm, sw - 2, (timeT + timeB) / 2);
    } else {
      g.setFontAlign(-1, 0).drawString(ampm, clockX + 68, (timeT + timeB) / 2);
    }

    if (timerLocked) {
      g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]);
      g.setFont("Vector", 14).setFontAlign(0, 0).drawString("LOCKED", sw / 2, timeB - 6);
    }
  }

  // --- BOTTOM BAR ---
  g.setColor(COLORS.GRAY[0], COLORS.GRAY[1], COLORS.GRAY[2]).drawLine(
    0,
    timeB,
    sw,
    timeB,
  );
  const bY = sh - 12;

  if (swState !== "off" && showControls) {
    // --- Stopwatch controls: LAP | PAUSE/START | RESET ---
    // LAP button (left)
    g.setColor(COLORS.BLUE[0], COLORS.BLUE[1], COLORS.BLUE[2]).fillRect(
      0,
      timeB + 1,
      sw / 3 - 1,
      sh,
    );
    setTextColor("BLUE");
    g.setFont("6x8", 1)
      .setFontAlign(0, 0)
      .drawString("LAP", sw / 6, bY);
    drawIcons(sw / 6, timeB + 22, "play");

    // PAUSE/START button (middle)
    const isR = swState === "running";
    const midBgName = isR ? "ORANGE" : "GREEN";
    const midBg = COLORS[midBgName];
    g.setColor(midBg[0], midBg[1], midBg[2]).fillRect(
      sw / 3 + 1,
      timeB + 1,
      (sw * 2) / 3 - 1,
      sh,
    );
    setTextColor(midBgName);
    g.setFont("6x8", 1).drawString(isR ? "PAUSE" : "START", sw / 2, bY);
    drawIcons(sw / 2, timeB + 22, isR ? "pause" : "play");

    // RESET button (right)
    g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]).fillRect(
      (sw * 2) / 3 + 1,
      timeB + 1,
      sw,
      sh,
    );
    setTextColor("RED");
    g.setFont("6x8", 1).drawString("RESET", (sw * 5) / 6, bY);
    drawIcons((sw * 5) / 6, timeB + 22, "reset");
  } else if (timerState !== "off" && isAddMode) {
    // --- Timer add-mode buttons: +10 | +20 | RESET ---
    // +10 MIN (left)
    g.setColor(COLORS.ORANGE[0], COLORS.ORANGE[1], COLORS.ORANGE[2]).fillRect(
      0,
      timeB + 1,
      sw / 3 - 1,
      sh,
    );
    setTextColor("ORANGE");
    g.setFont("Vector", 16)
      .setFontAlign(0, 0)
      .drawString("+10", sw / 6, timeB + 22);
    g.setFont("6x8", 1).drawString("MIN", sw / 6, bY);

    // +20 MIN (middle)
    g.setColor(COLORS.BLUE[0], COLORS.BLUE[1], COLORS.BLUE[2]).fillRect(
      sw / 3 + 1,
      timeB + 1,
      (sw * 2) / 3 - 1,
      sh,
    );
    setTextColor("BLUE");
    g.setFont("Vector", 16).drawString("+20", sw / 2, timeB + 22);
    g.setFont("6x8", 1).drawString("MIN", sw / 2, bY);

    // RESET TIMER (right)
    g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]).fillRect(
      (sw * 2) / 3 + 1,
      timeB + 1,
      sw,
      sh,
    );
    setTextColor("RED");
    drawIcons((sw * 5) / 6, timeB + 30, "reset"); // Centered with icon
  } else {
    // --- Normal watchface bottom: STEPS | CALORIES | WATER ---
    // STEPS (left)
    const s = stats.todaySteps;
    const net = stats.totalNet;
    const remSteps = Math.max(0, Math.round(net / CAL_PER_STEP));
    const stepsBgName = s === 0 ? "YELLOW" : "ORANGE";
    const stepsBg = COLORS[stepsBgName];
    g.setColor(stepsBg[0], stepsBg[1], stepsBg[2]).fillRect(
      0,
      timeB + 1,
      sw / 3 - 1,
      sh,
    );
    setTextColor(stepsBgName);

    if (displayMode === 0) {
      // Steps mode
      g.setFont("Vector", 14)
        .setFontAlign(0, 0)
        .drawString("-" + remSteps, sw / 6, timeB + 28);
      g.setFont("Vector", 20).drawString(s, sw / 6, timeB + 46);
    } else if (displayMode === 1) {
      // KM mode
      g.setFont("Vector", 14)
        .setFontAlign(0, 0)
        .drawString(
          "-" + (remSteps * STRIDE_KM).toFixed(2),
          sw / 6,
          timeB + 28,
        );
      g.setFont("Vector", 22).drawString(
        (s * STRIDE_KM).toFixed(2),
        sw / 6,
        timeB + 46,
      );
    } else {
      // Marathon Units mode
      const currentKm = s * STRIDE_KM;
      const remKm = remSteps * STRIDE_KM;
      const muDisplay = formatMarathonUnits(currentKm);

      // Check if we just hit an exact fraction (no < or + or -)
      if (displayMode === 2 && muDisplay !== lastMUDisplay) {
        // Check if current display is exact (no symbols)
        if (
          muDisplay.indexOf("<") === -1 &&
          muDisplay.indexOf("+") === -1 &&
          muDisplay.indexOf("-") === -1 &&
          muDisplay !== "0"
        ) {
          // Buzz for 3 seconds
          Bangle.buzz(3000);
        }
        lastMUDisplay = muDisplay;
      }

      g.setFont("Vector", 14)
        .setFontAlign(0, 0)
        .drawString("-" + formatMarathonUnits(remKm), sw / 6, timeB + 28);
      g.setFont("Vector", 20).drawString(muDisplay, sw / 6, timeB + 46);
    }

    // Label strip
    g.setColor(0, 0, 0).fillRect(0, timeB + 1, sw / 3 - 1, timeB + 16);
    g.setColor(1, 1, 1)
      .setFont("6x8", 1)
      .setFontAlign(0, 0)
      .drawString(
        displayMode === 0 ? "STEPS" : displayMode === 1 ? "KM" : "MU",
        sw / 6,
        timeB + 8,
      );

    // CALORIES (middle)
    const midL = sw / 3 + 1,
      midR = (sw * 2) / 3 - 1;
    g.setColor(COLORS.PURPLE[0], COLORS.PURPLE[1], COLORS.PURPLE[2]).fillRect(
      midL,
      timeB + 1,
      midR,
      sh,
    );
    if (!stats.todayManual) {
      g.setColor(COLORS.RED[0], COLORS.RED[1], COLORS.RED[2]);
      g.drawRect(midL, timeB + 1, midR, sh).drawRect(
        midL + 1,
        timeB + 2,
        midR - 1,
        sh - 1,
      );
    }
    setTextColor("PURPLE");
    const netText = (net > 0 ? "+" : "") + net;
    g.setFont("Vector", 14)
      .setFontAlign(0, 0)
      .drawString(netText, sw / 2, timeB + 28);
    g.setFont("Vector", 24).drawString(
      stats.todayActiveBurn,
      sw / 2,
      timeB + 46,
    );
    // CALORIES label strip
    g.setColor(0, 0, 0).fillRect(midL, timeB + 1, midR, timeB + 16);
    g.setColor(1, 1, 1)
      .setFont("6x8", 1)
      .setFontAlign(0, 0)
      .drawString("CALORIES", sw / 2, timeB + 8);

    // WATER (right)
    const waterBgName = appData.water >= WATER_GOAL_DEFAULT ? "GREEN" : "BLUE";
    const waterBg = COLORS[waterBgName];
    g.setColor(waterBg[0], waterBg[1], waterBg[2]).fillRect(
      (sw * 2) / 3 + 1,
      timeB + 1,
      sw,
      sh,
    );
    setTextColor(waterBgName);
    g.setFont("Vector", 32)
      .setFontAlign(0, 0)
      .drawString(appData.water, (sw * 5) / 6, timeB + 38);
    // WATER label strip
    g.setColor(0, 0, 0).fillRect((sw * 2) / 3 + 1, timeB + 1, sw, timeB + 16);
    g.setColor(1, 1, 1)
      .setFont("6x8", 1)
      .setFontAlign(0, 0)
      .drawString("WATER", (sw * 5) / 6, timeB + 8);
  }
}

// --- Console Testing Commands ---
// These functions allow simulating charging events from the Espruino IDE console.
function simulateChargingStart() {
  console.log("Simulating charging start...");
  if (chargeSummaryTimeoutId) {
    clearTimeout(chargeSummaryTimeoutId);
    chargeSummaryTimeoutId = null;
  }
  showChargeSummary = false;
  isCharging = true;
  chargeStartTime = Date.now();
  initialChargePercentage = displayedBatteryPercentage; // Use current displayed for simulation
  Bangle.buzz(200); // A short buzz for console testing, not the full 2s
  render();
}

function simulateChargingEnd() {
  console.log("Simulating charging end...");
  isCharging = false;
  chargeEndTime = Date.now();
  finalChargePercentage = displayedBatteryPercentage; // Use current displayed for simulation
  showChargeSummary = true;
  if (chargeSummaryTimeoutId) {
    clearTimeout(chargeSummaryTimeoutId); // Clear any existing timeout before setting a new one
  }
  chargeSummaryTimeoutId = setTimeout(() => {
    showChargeSummary = false;
    chargeSummaryTimeoutId = null;
    render();
  }, 10000); // Display summary for 10 seconds
  render();
}

// Example usage in console:
// displayedBatteryPercentage = 30; // Set a mock initial percentage
// simulateChargingStart();
// // ... wait a bit ...
// displayedBatteryPercentage = 75; // Set a mock final percentage
// simulateChargingEnd();
//
// You can also set a specific initial and final percentage directly for testing:
// chargeStartTime = Date.now() - 3600000; // 1 hour ago
// initialChargePercentage = 20;
// displayedBatteryPercentage = 80;
// simulateChargingEnd();

// --- INTERACTION ---

Bangle.on("touch", (b, xy) => {
  if (timerLocked) return;
  if (Date.now() - lastMenuClose < 500) return;

  // Handle calorie grid
  if (uiMode === "calorie_grid") {
    const colWidth = sw / 3;

    // Check if tap is on an edit button
    if (xy.y > sh - 45) {
      for (let i = 0; i < ROLLING_DAYS; i++) {
        if (xy.x >= colWidth * i && xy.x < colWidth * (i + 1)) {
          showCalorieEdit(i);
          return;
        }
      }
    } else {
      // Tap anywhere else exits
      exitCalorieUI();
    }
    return;
  }

  // Handle calorie edit - tap on number to save
  if (uiMode === "calorie_edit") {
    // Tap on the number area to save
    if (xy.y > sh / 2 - 40 && xy.y < sh / 2 + 40) {
      saveCalorieEdit();
    }
    return;
  }

  if (intakePrompted) return;

  if (xy.y < timeT) {
    if (xy.x < sw / 2) {
      if (timerLocked) return;
      if (!isAddMode) {
        isAddMode = true;
        addModeTimeout = Date.now() + 5000;
        replaceNext = true;
        addTimerTime(60000, timerState === "off" || timerState === "elapsed");
      } else {
        addTimerTime(60000, false);
      }
    } else {
      if (timerState !== "off" && isAddMode) {
        addTimerTime(300000, replaceNext);
        if (replaceNext) replaceNext = false;
      } else if (swState === "off") {
        swState = "running";
        swStart = Date.now();
        swLastInteraction = Date.now();
        if (swInterval) clearInterval(swInterval);
        swInterval = setInterval(updateSW, 250);
      } else {
        showControls = !showControls;
        if (controlsTimeout) clearTimeout(controlsTimeout);
        controlsTimeout = setTimeout(() => {
          showControls = false;
          render();
        }, 10000);
      }
    }
  } else if (xy.y > timeB) {
    if (swState !== "off" && showControls) {
      swLastInteraction = Date.now();
      if (xy.x < sw / 3) {
        let total =
          swElapsed + (swState === "running" ? Date.now() - swStart : 0);
        laps.push({
          n: laps.length + 1,
          d: total - (laps.length ? laps[laps.length - 1].t : 0),
          t: total,
        });
        lapDisplay = laps
          .slice(-4)
          .reverse()
          .map((l) => "L" + l.n + ": " + formatTime(l.d, true));
        if (lapTimeout) clearTimeout(lapTimeout);
        lapTimeout = setTimeout(() => {
          lapDisplay = null;
          render();
        }, 5000);
      } else if (xy.x < (sw * 2) / 3) {
        if (swState === "running") {
          swElapsed += Date.now() - swStart;
          swState = "paused";
          if (swInterval) clearInterval(swInterval);
          swInterval = null;
        } else {
          swStart = Date.now();
          swState = "running";
          if (swInterval) clearInterval(swInterval);
          swInterval = setInterval(updateSW, 250);
        }
      } else {
        swState = "off";
        swElapsed = 0;
        laps = [];
        if (swInterval) clearInterval(swInterval);
        swInterval = null;
        showControls = false;
      }
    } else if (timerState !== "off" && isAddMode) {
      if (timerLocked) return;
      addModeTimeout = Date.now() + 5000;
      if (xy.x < sw / 3) {
        addTimerTime(600000, replaceNext);
        if (replaceNext) replaceNext = false;
      } else if (xy.x < (sw * 2) / 3) {
        addTimerTime(1200000, replaceNext);
        if (replaceNext) replaceNext = false;
      } else {
        timerState = "off";
        timerDuration = 0;
        lastBuzzSec = 0;
        isAddMode = false;
        timerLocked = false;
        addModeTimeout = 0;
        replaceNext = false;
        if (timerInterval) clearInterval(timerInterval);
        timerInterval = null;
      }
    } else {
      if (xy.x < sw / 3) {
        displayMode = (displayMode + 1) % 3; // Cycle: 0 â>> 1 â>> 2 â>> 0
        Bangle.buzz(20);
      } else if (xy.x < (sw * 2) / 3) showCalorieGrid();
      else {
        appData.water++;
        if (appData.water > 10) appData.water = 0;
        saveData();
        Bangle.buzz(40);
      }
    }
  } else {
    if (timerState !== "off") {
      timerLocked = true;
      isAddMode = false;
      Bangle.setLocked(true);
      setTimeout(() => { timerLocked = false; Bangle.setLocked(false); render(); }, 25000);
      render();
    }
  }
  render();
});

Bangle.on("swipe", (lr, ud) => {
  if (uiMode === "calorie_edit") {
    if (lr === 1) {
      editDigitPos = (editDigitPos + 1) % 4;
      render();
    } else if (lr === -1) {
      editDigitPos = (editDigitPos - 1 + 4) % 4;
      render();
    } else if (ud === 1) {
      // Swipe up - increment digit
      let digit = getDigit(editValue, editDigitPos);
      digit = (digit + 1) % 10;
      editValue = setDigit(editValue, editDigitPos, digit);
      if (editValue > 5000) editValue = 5000;
      render();
    } else if (ud === -1) {
      // Swipe down - decrement digit
      let digit = getDigit(editValue, editDigitPos);
      digit = (digit - 1 + 10) % 10;
      editValue = setDigit(editValue, editDigitPos, digit);
      render();
    }
  }
});

  // Trigger immediate redraw on Bluetooth connection (e.g. Web IDE time sync)
  if (typeof NRF !== "undefined") {
    NRF.on("connect", () => {
      setTimeout(render, 1000);
    });
  }

  setupUI();
  setInterval(render, 60000);
  render();