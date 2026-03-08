const express = require('express');
const path = require('path');
const Database = require('better-sqlite3');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const cookieParser = require('cookie-parser');
const PDFDocument = require('pdfkit');

const app = express();
const PORT = 3000;
const JWT_SECRET = 'seminary-library-super-secret-key';
const DB_PATH = path.join(__dirname, 'library.db');

// Middleware
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

// Serve static files
app.use(express.static(path.join(__dirname, 'public')));

// Initialize SQLite database (better-sqlite3 works on Node 22)
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');

// Create tables if they do not exist
db.prepare(
  `CREATE TABLE IF NOT EXISTS admins (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL
  )`
).run();

db.prepare(
  `CREATE TABLE IF NOT EXISTS students (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT UNIQUE NOT NULL
  )`
).run();

db.prepare(
  `CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    student_id INTEGER NOT NULL,
    student_name TEXT NOT NULL,
    seat_number INTEGER NOT NULL,
    in_time TEXT NOT NULL,
    out_time TEXT NOT NULL,
    date TEXT NOT NULL,
    end_date TEXT,
    fee REAL NOT NULL,
    payment_status TEXT NOT NULL DEFAULT 'Pending',
    FOREIGN KEY (student_id) REFERENCES students(id)
  )`
).run();

// Ensure end_date column exists on older databases
try {
  db.prepare('ALTER TABLE bookings ADD COLUMN end_date TEXT').run();
} catch (e) {
  // ignore if column already exists
}

// Ensure default admin exists
(() => {
  try {
    const defaultUsername = 'admin';
    const defaultPassword = 'admin123';
    const existing = db
      .prepare('SELECT id FROM admins WHERE username = ?')
      .get(defaultUsername);
    if (!existing) {
      const hash = bcrypt.hashSync(defaultPassword, 10);
      db.prepare(
        'INSERT INTO admins (username, password) VALUES (?, ?)'
      ).run(defaultUsername, hash);
      console.log('Default admin created (admin/admin123).');
    }
  } catch (err) {
    console.error('Error ensuring default admin', err);
  }
})();

// Helper functions
function generateToken(admin) {
  return jwt.sign(
    { id: admin.id, username: admin.username },
    JWT_SECRET,
    { expiresIn: '8h' }
  );
}

function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const tokenFromHeader = authHeader && authHeader.split(' ')[1];
  const token = tokenFromHeader || req.cookies.token;

  if (!token) {
    return res.status(401).json({ message: 'Unauthorized' });
  }

  jwt.verify(token, JWT_SECRET, (err, user) => {
    if (err) {
      return res.status(403).json({ message: 'Invalid token' });
    }
    req.user = user;
    next();
  });
}

function getTodayISO() {
  const now = new Date();
  return now.toISOString().slice(0, 10); // YYYY-MM-DD
}

function getTomorrowISO() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return d.toISOString().slice(0, 10);
}

function getDateAfterDays(days) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
}

function parseDateTime(dateStr, timeStr) {
  return new Date(`${dateStr}T${timeStr}:00`);
}

function getSeatStatusForTodaySeat(bookingsForSeat) {
  if (!bookingsForSeat || bookingsForSeat.length === 0) {
    return 'available';
  }
  const now = new Date();
  const nowMs = now.getTime();
  const THIRTY_MIN = 30 * 60 * 1000;
  let status = 'available';

  bookingsForSeat.forEach((b) => {
    const start = parseDateTime(b.date, b.in_time).getTime();
    const end = parseDateTime(b.date, b.out_time).getTime();
    if (nowMs >= start && nowMs < end) {
      if (end - nowMs <= THIRTY_MIN) {
        status = 'expiring';
      } else {
        status = 'occupied';
      }
    }
  });

  return status;
}

// Routes

// Authentication
app.post('/api/auth/login', (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res
      .status(400)
      .json({ message: 'Username and password are required' });
  }

  try {
    const admin = db
      .prepare('SELECT * FROM admins WHERE username = ?')
      .get(username);
    if (!admin) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const match = bcrypt.compareSync(password, admin.password);
    if (!match) {
      return res.status(401).json({ message: 'Invalid credentials' });
    }

    const token = generateToken(admin);
    res.cookie('token', token, {
      httpOnly: true,
      sameSite: 'lax'
    });
    return res.json({ token });
  } catch (err) {
    console.error('Login error', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Protected API routes below
app.use('/api', authenticateToken);

// Seats overview (today)
app.get('/api/seats', (req, res) => {
  const today = getTodayISO();
  try {
    const rows = db
      .prepare(
        'SELECT * FROM bookings WHERE date = ? ORDER BY seat_number, in_time'
      )
      .all(today);

    const bySeat = {};
    rows.forEach((b) => {
      if (!bySeat[b.seat_number]) bySeat[b.seat_number] = [];
      bySeat[b.seat_number].push(b);
    });

    const seats = [];
    for (let i = 1; i <= 72; i++) {
      const seatBookings = bySeat[i] || [];
      const status = getSeatStatusForTodaySeat(seatBookings);
      seats.push({
        seat_number: i,
        status,
        bookings: seatBookings
      });
    }

    res.json(seats);
  } catch (err) {
    console.error('Error fetching seats', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Bookings CRUD
app.get('/api/bookings', (req, res) => {
  const { q, seat } = req.query;
  const filters = [];
  const params = [];

  if (q) {
    filters.push('s.name LIKE ?');
    params.push(`%${q}%`);
  }
  if (seat) {
    filters.push('b.seat_number = ?');
    params.push(parseInt(seat, 10));
  }

  const whereClause = filters.length ? `WHERE ${filters.join(' AND ')}` : '';

  const sql = `
    SELECT b.*, s.name AS student_name
    FROM bookings b
    JOIN students s ON b.student_id = s.id
    ${whereClause}
    ORDER BY b.date DESC, b.in_time ASC
  `;

  try {
    const rows = db.prepare(sql).all(...params);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching bookings', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.post('/api/bookings', (req, res) => {
  const {
    student_name,
    seat_number,
    in_time,
    out_time,
    date,
    end_date,
    fee,
    payment_status
  } = req.body;

  if (
    !student_name ||
    !seat_number ||
    !in_time ||
    !out_time ||
    !date ||
    fee == null
  ) {
    return res.status(400).json({ message: 'Missing required fields' });
  }

  const seatNum = parseInt(seat_number, 10);
  const effectiveEndDate = end_date || date;

  try {
    db.prepare('INSERT OR IGNORE INTO students (name) VALUES (?)').run(
      student_name
    );

    const student = db
      .prepare('SELECT id FROM students WHERE name = ?')
      .get(student_name);

    if (!student) {
      return res.status(500).json({ message: 'Internal server error' });
    }

    const result = db
      .prepare(
        `INSERT INTO bookings
        (student_id, student_name, seat_number, in_time, out_time, date, end_date, fee, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        student.id,
        student_name,
        seatNum,
        in_time,
        out_time,
        date,
        effectiveEndDate,
        fee,
        payment_status || 'Pending'
      );

    res.status(201).json({
      id: result.lastInsertRowid,
      student_id: student.id,
      student_name,
      seat_number: seatNum,
      in_time,
      out_time,
      date,
      end_date: effectiveEndDate,
      fee,
      payment_status: payment_status || 'Pending'
    });
  } catch (err) {
    console.error('Error inserting booking', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.put('/api/bookings/:id', (req, res) => {
  const bookingId = parseInt(req.params.id, 10);
  const {
    student_name,
    seat_number,
    in_time,
    out_time,
    date,
    end_date,
    fee,
    payment_status
  } = req.body;

  try {
    const existing = db
      .prepare('SELECT * FROM bookings WHERE id = ?')
      .get(bookingId);

    if (!existing) {
      return res.status(404).json({ message: 'Booking not found' });
    }

    const updatedStudentName = student_name || existing.student_name;
    const updatedEndDate = end_date || existing.end_date || existing.date;

    // Update student name
    db.prepare('UPDATE students SET name = ? WHERE id = ?').run(
      updatedStudentName,
      existing.student_id
    );

    // Update booking
    db.prepare(
      `UPDATE bookings
       SET student_name = ?, seat_number = ?, in_time = ?, out_time = ?, date = ?, end_date = ?, fee = ?, payment_status = ?
       WHERE id = ?`
    ).run(
      updatedStudentName,
      seat_number || existing.seat_number,
      in_time || existing.in_time,
      out_time || existing.out_time,
      date || existing.date,
      updatedEndDate,
      fee != null ? fee : existing.fee,
      payment_status || existing.payment_status,
      bookingId
    );

    return res.json({ message: 'Booking updated' });
  } catch (err) {
    console.error('Error updating booking', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.delete('/api/bookings/:id', (req, res) => {
  const bookingId = parseInt(req.params.id, 10);
  try {
    const result = db
      .prepare('DELETE FROM bookings WHERE id = ?')
      .run(bookingId);
    if (result.changes === 0) {
      return res.status(404).json({ message: 'Booking not found' });
    }
    res.json({ message: 'Booking deleted' });
  } catch (err) {
    console.error('Error deleting booking', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Students (basic list)
app.get('/api/students', (req, res) => {
  try {
    const rows = db
      .prepare('SELECT * FROM students ORDER BY name ASC')
      .all();
    res.json(rows);
  } catch (err) {
    console.error('Error fetching students', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Dashboard summary
app.get('/api/dashboard/summary', (req, res) => {
  const today = getTodayISO();
  const tomorrow = getTomorrowISO();
  const inSevenDays = getDateAfterDays(7);
  const inThirtyDays = getDateAfterDays(30);

  try {
    const rows = db.prepare('SELECT * FROM bookings').all();

    let occupiedSeatsSet = new Set();
    let expiringToday = 0;
    let expiringTomorrow = 0;
    let expiringThisWeek = 0;
    let expiringNext30Days = 0;

    rows.forEach((b) => {
      const startDate = b.date;
      const endDate = b.end_date || b.date;

      if (!startDate || !endDate) return;

      // Seat is considered occupied if today's date is within the subscription window
      if (today >= startDate && today <= endDate) {
        occupiedSeatsSet.add(b.seat_number);
      }

      // Expiry statistics are based on subscription end date
      if (endDate === today) {
        expiringToday += 1;
      }

      if (endDate === tomorrow) {
        expiringTomorrow += 1;
      }

      if (endDate > today && endDate <= inSevenDays) {
        expiringThisWeek += 1;
      }

      if (endDate > today && endDate <= inThirtyDays) {
        expiringNext30Days += 1;
      }
    });

    const seatsOccupied = occupiedSeatsSet.size;
    const seatsAvailable = 72 - seatsOccupied;

    res.json({
      seatsOccupied,
      seatsAvailable,
      expiringToday,
      expiringTomorrow,
      thisWeekExpiry: expiringThisWeek,
      next30DaysExpiry: expiringNext30Days
    });
  } catch (err) {
    console.error('Error fetching dashboard data', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Revenue endpoints
app.get('/api/revenue/summary', (req, res) => {
  const today = getTodayISO();
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    .toISOString()
    .slice(0, 10);
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0)
    .toISOString()
    .slice(0, 10);

  const sqlToday =
    "SELECT IFNULL(SUM(fee), 0) AS total FROM bookings WHERE date = ? AND payment_status = 'Paid'";
  const sqlMonth =
    "SELECT IFNULL(SUM(fee), 0) AS total FROM bookings WHERE date BETWEEN ? AND ? AND payment_status = 'Paid'";
  const sqlPending =
    "SELECT IFNULL(SUM(fee), 0) AS total FROM bookings WHERE payment_status = 'Pending'";

  try {
    const todayRow = db.prepare(sqlToday).get(today);
    const monthRow = db.prepare(sqlMonth).get(monthStart, monthEnd);
    const pendingRow = db.prepare(sqlPending).get();

    res.json({
      todayRevenue: todayRow.total,
      monthlyRevenue: monthRow.total,
      pendingFees: pendingRow.total
    });
  } catch (err) {
    console.error('Error fetching revenue summary', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.get('/api/revenue/daily', (req, res) => {
  const now = new Date();
  const startDate = getDateAfterDays(-29); // last 30 days including today

  const sql = `
    SELECT date, IFNULL(SUM(fee), 0) AS total
    FROM bookings
    WHERE date >= ? AND payment_status = 'Paid'
    GROUP BY date
    ORDER BY date ASC
  `;

  try {
    const rows = db.prepare(sql).all(startDate);
    res.json(rows);
  } catch (err) {
    console.error('Error fetching daily revenue', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.get('/api/revenue/monthly', (req, res) => {
  const sql = `
    SELECT SUBSTR(date, 1, 7) AS month, IFNULL(SUM(fee), 0) AS total
    FROM bookings
    WHERE payment_status = 'Paid'
    GROUP BY SUBSTR(date, 1, 7)
    ORDER BY month ASC
  `;

  try {
    const rows = db.prepare(sql).all();
    res.json(rows);
  } catch (err) {
    console.error('Error fetching monthly revenue', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Alerts
app.get('/api/alerts', (req, res) => {
  try {
    const today = getTodayISO();
    const rows = db.prepare('SELECT * FROM bookings').all();

    const alerts = [];

    rows.forEach((b) => {
      const effectiveEnd = b.end_date || b.date;
      if (!effectiveEnd) return;

      // Subscription ending today
      if (effectiveEnd === today) {
        alerts.push({
          type: 'seat_expiring_today',
          seat_number: b.seat_number,
          student_name: b.student_name,
          date: effectiveEnd,
          in_time: b.in_time,
          out_time: b.out_time,
          message: `Subscription for ${b.student_name} on Seat ${b.seat_number} ends today (${effectiveEnd}).`
        });
      }

      // Subscription already ended
      if (effectiveEnd < today) {
        alerts.push({
          type: 'seat_expired',
          seat_number: b.seat_number,
          student_name: b.student_name,
          date: effectiveEnd,
          in_time: b.in_time,
          out_time: b.out_time,
          message: `Subscription for ${b.student_name} on Seat ${b.seat_number} ended on ${effectiveEnd}.`
        });
      }

      // Fee pending (based on subscription end date)
      if (b.payment_status === 'Pending' && effectiveEnd <= today) {
        alerts.push({
          type: 'fee_pending',
          seat_number: b.seat_number,
          student_name: b.student_name,
          date: effectiveEnd,
          in_time: b.in_time,
          out_time: b.out_time,
          message: `Pending fee for ${b.student_name} on Seat ${b.seat_number} (subscription until ${effectiveEnd}).`
        });
      }
    });

    res.json(alerts);
  } catch (err) {
    console.error('Error fetching alerts', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Excel import/export (JSON payload, XLSX handled on frontend)
app.get('/api/students/export', (req, res) => {
  const sql = `
    SELECT student_name AS Name,
           seat_number AS Seat,
           in_time AS InTime,
           out_time AS OutTime,
           fee AS Fee,
           date AS Date,
           end_date AS EndDate,
           payment_status AS PaymentStatus
    FROM bookings
    ORDER BY date DESC, in_time ASC
  `;

  try {
    const rows = db.prepare(sql).all();
    res.json(rows);
  } catch (err) {
    console.error('Error exporting students', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

app.post('/api/students/import', (req, res) => {
  const { rows } = req.body;
  if (!Array.isArray(rows)) {
    return res.status(400).json({ message: 'rows array is required' });
  }

  try {
    const insertMany = db.transaction((importRows) => {
      const insertStudent = db.prepare(
        'INSERT OR IGNORE INTO students (name) VALUES (?)'
      );
      const getStudent = db.prepare(
        'SELECT id FROM students WHERE name = ?'
      );
      const insertBooking = db.prepare(
        `INSERT INTO bookings
        (student_id, student_name, seat_number, in_time, out_time, date, fee, payment_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      );

      importRows.forEach((r) => {
        const name = r.Name || r.name;
        const seat = parseInt(r.Seat || r.seat, 10);
        const inTime = r.InTime || r.in_time;
        const outTime = r.OutTime || r.out_time;
        const fee = parseFloat(r.Fee || r.fee || 0);
        const date = r.Date || r.date || getTodayISO();
        const endDate =
          r.EndDate || r.end_date || r.end_date || null;
        const paymentStatus = r.PaymentStatus || r.payment_status || 'Pending';

        if (!name || !seat || !inTime || !outTime) {
          return;
        }

        insertStudent.run(name);
        const student = getStudent.get(name);
        if (!student) return;

        insertBooking.run(
          student.id,
          name,
          seat,
          inTime,
          outTime,
          date,
          endDate || date,
          fee,
          paymentStatus
        );
      });
    });

    insertMany(rows);

    res.json({ message: 'Import completed.' });
  } catch (err) {
    console.error('Error importing students', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Booking PDF card
app.get('/api/bookings/:id/pdf', (req, res) => {
  const bookingId = parseInt(req.params.id, 10);
  if (Number.isNaN(bookingId)) {
    return res.status(400).json({ message: 'Invalid booking id' });
  }

  try {
    const booking = db
      .prepare('SELECT * FROM bookings WHERE id = ?')
      .get(bookingId);

    if (!booking) {
      return res.status(404).json({ message: 'Booking not found' });
    }

    const doc = new PDFDocument({ size: 'A5', margin: 32 });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="seat-${booking.seat_number}-student-${booking.student_name
        .replace(/\s+/g, '_')
        .toLowerCase()}.pdf"`
    );

    doc.pipe(res);

    // Header
    doc
      .fontSize(10)
      .fillColor('#64748b')
      .text('Seminary Library', { align: 'left' });
    doc
      .moveDown(0.2)
      .fontSize(18)
      .fillColor('#0f172a')
      .text('Seat Pass', { align: 'left' });

    doc.moveDown(0.6);

    // Student + seat info
    doc
      .fontSize(12)
      .fillColor('#020617')
      .text(`Student: ${booking.student_name}`);
    doc
      .moveDown(0.2)
      .fontSize(11)
      .fillColor('#020617')
      .text(`Seat Number: ${booking.seat_number}`);

    const startDate = booking.date;
    const endDate = booking.end_date || booking.date;

    doc
      .moveDown(0.4)
      .fontSize(11)
      .fillColor('#020617')
      .text(`Subscription: ${startDate} → ${endDate}`);

    doc
      .moveDown(0.2)
      .fontSize(11)
      .text(`Daily Timing: ${booking.in_time} – ${booking.out_time}`);

    doc
      .moveDown(0.4)
      .fontSize(11)
      .text(`Fee: ₹${booking.fee}`);

    doc
      .moveDown(0.2)
      .fontSize(11)
      .text(`Payment Status: ${booking.payment_status}`);

    doc
      .moveDown(1)
      .fontSize(9)
      .fillColor('#64748b')
      .text('Please carry this pass while using the library seat.', {
        align: 'left'
      });

    doc.end();
  } catch (err) {
    console.error('Error generating booking PDF', err);
    return res.status(500).json({ message: 'Internal server error' });
  }
});

// Fallback route for health
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

app.listen(PORT, () => {
  console.log(`Seminary Library server running at http://localhost:${PORT}`);
});

