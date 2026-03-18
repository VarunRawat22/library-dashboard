// Shared front-end logic for Seminary Library

const API_BASE = '';

function getToken() {
  return window.localStorage.getItem('seminary_token');
}

function setToken(token) {
  if (token) {
    window.localStorage.setItem('seminary_token', token);
  } else {
    window.localStorage.removeItem('seminary_token');
  }
}

async function apiFetch(path, options = {}) {
  const token = getToken();
  const headers = {
    ...(options.headers || {}),
    ...(options.body && !options.headers?.['Content-Type']
      ? { 'Content-Type': 'application/json' }
      : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  };

  const response = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers
  });

  if (response.status === 401 || response.status === 403) {
    setToken(null);
    if (!window.location.pathname.endsWith('login.html')) {
      window.location.href = '/login.html';
    }
    throw new Error('Unauthorized');
  }

  return response;
}

function ensureAuthenticated() {
  if (!getToken() && !window.location.pathname.endsWith('login.html')) {
    window.location.href = '/login.html';
  }
}

function formatCurrency(amount) {
  const n = Number(amount || 0);
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0
  }).format(n);
}

function formatTimeLabel(inTime, outTime) {
  return `${inTime} – ${outTime}`;
}

function computeBookingType(inTime, outTime) {
  if (!inTime || !outTime) return 'Hourly';
  const [ih, im] = inTime.split(':').map(Number);
  const [oh, om] = outTime.split(':').map(Number);
  const start = ih * 60 + im;
  const end = oh * 60 + om;
  const durationHours = (end - start) / 60;
  if (!isFinite(durationHours) || durationHours <= 0) return 'Hourly';
  if (durationHours >= 12) return 'Daily';
  return 'Hourly';
}

function navSetActive(currentPage) {
  const links = document.querySelectorAll('[data-nav-link]');
  links.forEach((link) => {
    const page = link.getAttribute('data-nav-link');
    if (page === currentPage) {
      link.classList.add('text-sky-400');
    } else {
      link.classList.remove('text-sky-400');
    }
  });
}

// Login page
function initLoginPage() {
  const form = document.getElementById('login-form');
  const errorEl = document.getElementById('login-error');

  if (!form) return;

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    errorEl.textContent = '';

    const formData = new FormData(form);
    const username = formData.get('username');
    const password = formData.get('password');

    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username, password })
      });

      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        errorEl.textContent = data.message || 'Login failed';
        return;
      }

      const data = await res.json();
      if (data.token) {
        setToken(data.token);
        window.location.href = '/dashboard.html';
      } else {
        errorEl.textContent = 'Invalid server response';
      }
    } catch (err) {
      console.error(err);
      errorEl.textContent = 'Network error. Please try again.';
    }
  });
}

// Dashboard page
async function loadDashboardSummary() {
  const cards = {
    occupied: document.getElementById('card-seats-occupied'),
    available: document.getElementById('card-seats-available'),
    today: document.getElementById('card-expiring-today'),
    tomorrow: document.getElementById('card-expiring-tomorrow'),
    week: document.getElementById('card-expiring-week'),
    month: document.getElementById('card-expiring-30')
  };

  try {
    const res = await apiFetch('/api/dashboard/summary');
    const data = await res.json();
    if (cards.occupied) cards.occupied.textContent = data.seatsOccupied ?? '0';
    if (cards.available) cards.available.textContent = data.seatsAvailable ?? '0';
    if (cards.today) cards.today.textContent = data.expiringToday ?? '0';
    if (cards.tomorrow) cards.tomorrow.textContent = data.expiringTomorrow ?? '0';
    if (cards.week) cards.week.textContent = data.thisWeekExpiry ?? '0';
    if (cards.month) cards.month.textContent = data.next30DaysExpiry ?? '0';
  } catch (err) {
    console.error('Error loading dashboard summary', err);
  }
}

async function loadRevenueSummary() {
  const todayEl = document.getElementById('revenue-today');
  const monthEl = document.getElementById('revenue-month');
  const pendingEl = document.getElementById('revenue-pending');

  try {
    const res = await apiFetch('/api/revenue/summary');
    const data = await res.json();
    if (todayEl) todayEl.textContent = formatCurrency(data.todayRevenue);
    if (monthEl) monthEl.textContent = formatCurrency(data.monthlyRevenue);
    if (pendingEl) pendingEl.textContent = formatCurrency(data.pendingFees);
  } catch (err) {
    console.error('Error loading revenue summary', err);
  }
}

async function loadAlertsPanel() {
  const listEl = document.getElementById('alerts-list');
  if (!listEl) return;

  try {
    const res = await apiFetch('/api/alerts');
    const alerts = await res.json();

    listEl.innerHTML = '';
    if (!alerts.length) {
      listEl.innerHTML =
        '<p class="text-sm text-slate-400">No alerts right now. All seats are healthy.</p>';
      return;
    }

    alerts.slice(0, 20).forEach((alert) => {
      const pillColor =
        alert.type === 'fee_pending'
          ? 'bg-amber-500/15 text-amber-300 border border-amber-500/40'
          : alert.type === 'seat_expired'
          ? 'bg-rose-500/15 text-rose-300 border border-rose-500/40'
          : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/40';

      const item = document.createElement('div');
      item.className =
        'flex items-start justify-between gap-3 rounded-xl bg-slate-900/40 px-3 py-2';
      item.innerHTML = `
        <div>
          <p class="text-xs font-medium text-slate-300">${alert.message}</p>
          <p class="mt-0.5 text-[11px] text-slate-500">
            Seat ${alert.seat_number} • ${alert.student_name} • ${alert.date} ${alert.in_time}–${alert.out_time}
          </p>
        </div>
        <span class="chip text-[10px] ${pillColor}">
          ${alert.type.replace(/_/g, ' ').toUpperCase()}
        </span>
      `;
      listEl.appendChild(item);
    });
  } catch (err) {
    console.error('Error loading alerts', err);
  }
}

async function initDashboardPage() {
  ensureAuthenticated();
  navSetActive('dashboard');
  await loadDashboardSummary();
  await loadRevenueSummary();
  await loadAlertsPanel();
  await initRevenueCharts();
}

// Revenue charts (Chart.js)
async function initRevenueCharts() {
  const dailyCanvas = document.getElementById('chart-daily-revenue');
  const monthlyCanvas = document.getElementById('chart-monthly-revenue');
  if (!dailyCanvas && !monthlyCanvas) return;

  try {
    const [dailyRes, monthlyRes] = await Promise.all([
      apiFetch('/api/revenue/daily'),
      apiFetch('/api/revenue/monthly')
    ]);
    const daily = await dailyRes.json();
    const monthly = await monthlyRes.json();

    if (dailyCanvas && window.Chart) {
      const labels = daily.map((d) => d.date);
      const values = daily.map((d) => d.total);
      new Chart(dailyCanvas.getContext('2d'), {
        type: 'bar',
        data: {
          labels,
          datasets: [
            {
              label: 'Daily Revenue',
              data: values,
              borderRadius: 8,
              backgroundColor: 'rgba(34,197,94,0.7)'
            }
          ]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: false }
          },
          scales: {
            x: {
              ticks: { color: '#9ca3af' },
              grid: { display: false }
            },
            y: {
              ticks: { color: '#9ca3af' },
              grid: { color: 'rgba(55,65,81,0.4)' }
            }
          }
        }
      });
    }

    if (monthlyCanvas && window.Chart) {
      const labels = monthly.map((m) => m.month);
      const values = monthly.map((m) => m.total);
      new Chart(monthlyCanvas.getContext('2d'), {
        type: 'line',
        data: {
          labels,
          datasets: [
            {
              label: 'Monthly Revenue',
              data: values,
              borderColor: 'rgba(59,130,246,0.9)',
              backgroundColor: 'rgba(59,130,246,0.1)',
              fill: true,
              tension: 0.35,
              borderWidth: 2,
              pointRadius: 3,
              pointBackgroundColor: '#22c55e'
            }
          ]
        },
        options: {
          responsive: true,
          plugins: {
            legend: { display: false }
          },
          scales: {
            x: {
              ticks: { color: '#9ca3af' },
              grid: { display: false }
            },
            y: {
              ticks: { color: '#9ca3af' },
              grid: { color: 'rgba(55,65,81,0.4)' }
            }
          }
        }
      });
    }
  } catch (err) {
    console.error('Error initialising revenue charts', err);
  }
}

// Seats page
function buildSeatCard(seat) {
  const card = document.createElement('button');
  const firstBooking = seat.bookings?.[0];
  const hasBooking = !!firstBooking;
  const subtitle = firstBooking
    ? `${firstBooking.student_name} • ${formatTimeLabel(
        firstBooking.in_time,
        firstBooking.out_time
      )}`
    : 'No bookings today';

  const bookingType = firstBooking
    ? computeBookingType(firstBooking.in_time, firstBooking.out_time)
    : 'Hourly';

  // Determine package end date and days left (for monthly / multi-month)
  let daysLeft = null;
  if (firstBooking && firstBooking.end_date) {
    const today = new Date();
    const end = new Date(firstBooking.end_date);
    const diffMs = end.setHours(23, 59, 59, 999) - today.getTime();
    daysLeft = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  }

  // Color logic:
  // - No booking -> green
  // - Booked hourly -> yellow
  // - Booked daily (full day) -> red
  let statusLabel = 'Available';
  let statusClass = 'seat-available';
  let icon = '✓';

  const packageExpiringSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 3;

  if (hasBooking && bookingType === 'Daily') {
    statusLabel = packageExpiringSoon
      ? `Ending in ${daysLeft}d`
      : 'Booked (Daily)';
    statusClass = 'seat-daily';
    icon = packageExpiringSoon ? '⏳' : '👤';
  } else if (hasBooking) {
    statusLabel = packageExpiringSoon
      ? `Ending in ${daysLeft}d`
      : 'Booked';
    statusClass = 'seat-expiring';
    icon = packageExpiringSoon ? '⏳' : '⏱';
  }

  const dotClass = !hasBooking
    ? 'bg-emerald-300'
    : bookingType === 'Daily'
    ? packageExpiringSoon
      ? 'bg-amber-300'
      : 'bg-rose-300'
    : packageExpiringSoon
    ? 'bg-amber-300'
    : 'bg-amber-300';

  card.className = `seat-card ${statusClass} flex flex-col justify-between rounded-2xl px-3.5 py-3 text-left shadow-lg shadow-black/50 border border-white/5 text-slate-50`;
  card.setAttribute('data-seat', seat.seat_number);

  card.innerHTML = `
    <div class="flex items-center justify-between gap-2">
      <div>
        <p class="text-xs font-medium text-slate-200/80">Seat</p>
        <p class="text-lg font-semibold tracking-tight">S${String(
          seat.seat_number
        ).padStart(2, '0')}</p>
      </div>
      <div class="flex flex-col items-end gap-1">
        <span class="badge-pill bg-slate-900/60 text-[10px] text-slate-100 border border-white/10">
          ${bookingType}
        </span>
        <div class="inline-flex items-center gap-1 rounded-full bg-slate-900/50 px-2 py-[3px] text-[10px]">
          <span class="status-dot ${dotClass}"></span>
          <span>${statusLabel}</span>
        </div>
      </div>
    </div>
    <div class="mt-3 flex items-center justify-between text-[11px] text-slate-100/85">
      <p class="line-clamp-2 max-w-[80%]">${subtitle}</p>
      <span class="ml-2 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/40 text-[11px]">
        ${icon}
      </span>
    </div>
  `;

  return card;
}

function openSeatModal(seat) {
  const overlay = document.getElementById('seat-modal');
  const titleEl = document.getElementById('seat-modal-title');
  const listEl = document.getElementById('seat-modal-list');

  if (!overlay || !titleEl || !listEl) return;

  titleEl.textContent = `Seat ${seat.seat_number} bookings`;
  listEl.innerHTML = '';

  if (!seat.bookings || seat.bookings.length === 0) {
    listEl.innerHTML =
      '<p class="text-sm text-slate-400">No bookings for this seat today.</p>';
  } else {
    seat.bookings.forEach((b) => {
      const row = document.createElement('div');
      row.className =
        'flex items-center justify-between rounded-xl bg-slate-900/40 px-3 py-2 text-xs';
      row.innerHTML = `
        <div>
          <p class="font-medium text-slate-100">${b.student_name}</p>
          <p class="mt-0.5 text-[11px] text-slate-400">${b.date} • ${b.in_time} – ${b.out_time}</p>
        </div>
        <div class="text-right text-[11px] text-slate-300">
          <p>${formatCurrency(b.fee)}</p>
          <p class="mt-0.5 ${
            b.payment_status === 'Paid' ? 'text-emerald-400' : 'text-amber-300'
          }">${b.payment_status}</p>
        </div>
      `;
      listEl.appendChild(row);
    });
  }

  overlay.classList.add('active');
}

function initSeatModalListeners() {
  const overlay = document.getElementById('seat-modal');
  const closeBtn = document.getElementById('seat-modal-close');
  if (!overlay) return;

  function close() {
    overlay.classList.remove('active');
  }

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) close();
  });
  if (closeBtn) closeBtn.addEventListener('click', close);
}

async function loadSeatsGrid() {
  const container = document.getElementById('seats-grid');
  const searchInput = document.getElementById('seats-search');
  if (!container) return;

  let seatsData = [];

  async function fetchSeats() {
    try {
      const res = await apiFetch('/api/seats');
      seatsData = await res.json();
      render();
    } catch (err) {
      console.error('Error loading seats', err);
    }
  }

  function render() {
    const q = (searchInput?.value || '').trim().toLowerCase();
    container.innerHTML = '';

    seatsData.forEach((seat) => {
      // Filter by seat number or student name
      const seatLabel = `seat ${seat.seat_number}`;
      const students =
        seat.bookings?.map((b) => b.student_name.toLowerCase()).join(' ') || '';
      if (q && !seatLabel.includes(q) && !students.includes(q)) return;

      const card = buildSeatCard(seat);
      card.addEventListener('click', () => openSeatModal(seat));
      container.appendChild(card);
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => render());
  }

  await fetchSeats();
  // auto-refresh every 60s for live occupancy
  setInterval(fetchSeats, 60000);
}

async function initSeatsPage() {
  ensureAuthenticated();
  navSetActive('seats');
  initSeatModalListeners();
  await loadSeatsGrid();
}

// Students page (booking management)
async function initStudentsPage() {
  ensureAuthenticated();
  navSetActive('students');
  const tableBody = document.getElementById('students-table-body');
  const searchInput = document.getElementById('students-search');
  const form = document.getElementById('student-form');
  const resetBtn = document.getElementById('student-form-reset');
  const importInput = document.getElementById('excel-import-input');
  const exportBtn = document.getElementById('excel-export-btn');

  let bookings = [];
  let editingId = null;

  async function fetchBookings() {
    try {
      const qRaw = (searchInput?.value || '').trim();
      const q = qRaw;
      const params = new URLSearchParams();
      if (q) params.set('q', q);
      const res = await apiFetch(`/api/bookings?${params.toString()}`);
      bookings = await res.json();
      renderTable();
    } catch (err) {
      console.error('Error loading bookings', err);
    }
  }

  function renderTable() {
    if (!tableBody) return;
    tableBody.innerHTML = '';
    if (!bookings.length) {
      const row = document.createElement('tr');
      row.innerHTML =
        '<td colspan="7" class="px-3 py-4 text-center text-sm text-slate-400">No students found yet.</td>';
      tableBody.appendChild(row);
      return;
    }

    bookings.forEach((b) => {
      const row = document.createElement('tr');
      row.className = 'border-b border-slate-800/80 text-xs';
      row.innerHTML = `
        <td class="px-3 py-2 text-slate-100">${b.student_name}</td>
        <td class="px-3 py-2 text-slate-300">${b.seat_number}</td>
        <td class="px-3 py-2 text-slate-300">${b.date}</td>
        <td class="px-3 py-2 text-slate-300">${b.end_date || '-'}</td>
        <td class="px-3 py-2 text-slate-300">${b.in_time}</td>
        <td class="px-3 py-2 text-slate-300">${b.out_time}</td>
        <td class="px-3 py-2 text-slate-300">${formatCurrency(b.fee)}</td>
        <td class="px-3 py-2">
          <span class="chip ${
            b.payment_status === 'Paid'
              ? 'bg-emerald-500/10 text-emerald-300 border border-emerald-500/40'
              : 'bg-amber-500/10 text-amber-300 border border-amber-500/40'
          }">${b.payment_status}</span>
        </td>
        <td class="px-3 py-2 text-right">
          <button data-pdf="${
            b.id
          }" class="mr-2 text-[11px] text-emerald-300 hover:text-emerald-200">Card</button>
          <button data-edit="${
            b.id
          }" class="mr-2 text-[11px] text-sky-300 hover:text-sky-200">Edit</button>
          <button data-delete="${
            b.id
          }" class="text-[11px] text-rose-300 hover:text-rose-200">Delete</button>
        </td>
      `;
      tableBody.appendChild(row);
    });

    tableBody.querySelectorAll('[data-edit]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-edit');
        const booking = bookings.find((b) => String(b.id) === String(id));
        if (!booking || !form) return;
        editingId = booking.id;
        form.student_name.value = booking.student_name;
        form.seat_number.value = booking.seat_number;
        form.date.value = booking.date;
        if (form.end_date) {
          form.end_date.value = booking.end_date || '';
        }
        form.in_time.value = booking.in_time;
        form.out_time.value = booking.out_time;
        form.fee.value = booking.fee;
        form.payment_status.value = booking.payment_status;
      });
    });

    tableBody.querySelectorAll('[data-pdf]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-pdf');
        // Cookie-based JWT from login is enough for auth here
        window.open(`/api/bookings/${id}/pdf`, '_blank');
      });
    });

    tableBody.querySelectorAll('[data-delete]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.getAttribute('data-delete');
        if (!confirm('Delete this booking?')) return;
        try {
          await apiFetch(`/api/bookings/${id}`, { method: 'DELETE' });
          await fetchBookings();
        } catch (err) {
          console.error('Error deleting booking', err);
        }
      });
    });
  }

  if (searchInput) {
    searchInput.addEventListener('input', () => fetchBookings());
  }

  if (form) {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const data = new FormData(form);
      const payload = {
        student_name: data.get('student_name'),
        seat_number: data.get('seat_number'),
        date: data.get('date'),
        end_date: data.get('end_date') || null,
        in_time: data.get('in_time'),
        out_time: data.get('out_time'),
        fee: Number(data.get('fee') || 0),
        payment_status: data.get('payment_status')
      };

      try {
        if (editingId) {
          await apiFetch(`/api/bookings/${editingId}`, {
            method: 'PUT',
            body: JSON.stringify(payload)
          });
        } else {
          await apiFetch('/api/bookings', {
            method: 'POST',
            body: JSON.stringify(payload)
          });
        }
        editingId = null;
        form.reset();
        await fetchBookings();
      } catch (err) {
        console.error('Error saving booking', err);
      }
    });
  }

  if (resetBtn && form) {
    resetBtn.addEventListener('click', () => {
      editingId = null;
      form.reset();
    });
  }

  // Excel export
  if (exportBtn) {
    exportBtn.addEventListener('click', async () => {
      if (!window.XLSX) return;
      try {
        const res = await apiFetch('/api/students/export');
        const rows = await res.json();
        const ws = XLSX.utils.json_to_sheet(rows);
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, ws, 'Students');
        XLSX.writeFile(wb, 'seminary-students.xlsx');
      } catch (err) {
        console.error('Error exporting Excel', err);
      }
    });
  }

  // Excel import
  if (importInput) {
    importInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || !window.XLSX) return;

      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const data = evt.target.result;
          const workbook = XLSX.read(data, { type: 'binary' });
          const sheetName = workbook.SheetNames[0];
          const sheet = workbook.Sheets[sheetName];
          const rows = XLSX.utils.sheet_to_json(sheet);
          await apiFetch('/api/students/import', {
            method: 'POST',
            body: JSON.stringify({ rows })
          });
          await fetchBookings();
        } catch (err) {
          console.error('Error importing Excel', err);
        } finally {
          importInput.value = '';
        }
      };
      reader.readAsBinaryString(file);
    });
  }

  await fetchBookings();
}

function initReportsPage() {
  ensureAuthenticated();
  navSetActive('reports');
}

function initSettingsPage() {
  ensureAuthenticated();
  navSetActive('settings');
  const logoutBtn = document.getElementById('logout-btn');
  if (logoutBtn) {
    logoutBtn.addEventListener('click', () => {
      setToken(null);
      window.location.href = '/login.html';
    });
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const page = document.body.dataset.page;
  switch (page) {
    case 'login':
      initLoginPage();
      break;
    case 'dashboard':
      initDashboardPage();
      break;
    case 'seats':
      initSeatsPage();
      break;
    case 'students':
      initStudentsPage();
      break;
    case 'reports':
      initReportsPage();
      break;
    case 'settings':
      initSettingsPage();
      break;
    default:
      ensureAuthenticated();
  }
});

