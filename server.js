// require('dotenv').config();
// const express = require('express');
// const http = require('http');
// const mongoose = require('mongoose');
// const cors = require('cors');
// const path = require('path');
// const { Server } = require('socket.io');

// const authRoutes = require('./routes/authRoutes');
// const orderRoutes = require('./routes/orderRoutes');
// const PrintOrder = require('./models/PrintOrder');

// const app = express();
// const server = http.createServer(app);

// const io = new Server(server, {
//   cors: {
//     origin: '*',
//     methods: ['GET', 'POST', 'PATCH', 'DELETE']
//   }
// });

// // Socket.io instance ko routes mein accessible rakhne ke liye
// app.set('io', io);

// app.use(cors());
// app.use(express.json());

// // Request Logger: Har aane wali request ko terminal mein dikhane ke liye
// app.use((req, res, next) => {
//   console.log(`--> [${req.method}] ${req.url}`, req.body);
//   next();
// });

// const PORT = process.env.PORT || 5000;

// // Health check & public uploaded PDF/Excel files
// app.get('/', (req, res) => {
//   res.json({ status: 'OK', service: 'CampusInk Backend API + Live Tracking' });
// });
// app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// app.use('/api/auth', authRoutes);
// app.use('/api/orders', orderRoutes);

// // --- LIVE BIKE TRACKING SOCKET EVENTS ---
// io.on('connection', (socket) => {
//   console.log(`Socket connected: ${socket.id}`);

//   // Customer, Admin aur Captain dono specific order room join karenge
//   socket.on('joinOrderRoom', (orderId) => {
//     if (!orderId) return;
//     socket.join(`order_${orderId}`);
//     console.log(`Socket ${socket.id} joined room order_${orderId}`);
//   });

//   // Captain phone se live GPS coordinates aate hi customer ko broadcast + DB update
//   socket.on('riderLocationUpdate', async ({ orderId, lat, lng, heading, speedKmh }) => {
//     if (!orderId || lat == null || lng == null) return;

//     const payload = {
//       orderId,
//       lat: Number(lat),
//       lng: Number(lng),
//       heading: heading != null ? Number(heading) : undefined,
//       speedKmh: speedKmh != null ? Number(speedKmh) : 0,
//       updatedAt: new Date()
//     };

//     io.to(`order_${orderId}`).emit('liveBikeLocation', payload);

//     try {
//       await PrintOrder.findByIdAndUpdate(orderId, {
//         riderLocation: {
//           lat: Number(lat),
//           lng: Number(lng),
//           updatedAt: new Date()
//         }
//       });
//     } catch (err) {
//       console.error('Rider location DB update error:', err.message);
//     }
//   });

//   // Captain ya Admin se order status update aate hi us order room mein broadcast
//   socket.on('orderStatusUpdated', async ({ orderId, status }) => {
//     if (!orderId || !status) return;

//     io.to(`order_${orderId}`).emit('orderStatusUpdated', {
//       orderId,
//       status,
//       updatedAt: new Date()
//     });

//     try {
//       await PrintOrder.findByIdAndUpdate(orderId, { status });
//     } catch (err) {
//       console.error('Order status DB update error:', err.message);
//     }
//   });

//   socket.on('disconnect', () => {
//     console.log(`Socket disconnected: ${socket.id}`);
//   });
// });

// mongoose.connect(process.env.MONGO_URI)
//   .then(() => {
//     console.log('Connected to MongoDB Atlas (CampusInk)');
//     server.listen(PORT, '0.0.0.0', () => {
//       console.log(`Server + Live Tracking running on http://0.0.0.0:${PORT}`);
//     });
//   })
//   .catch((err) => console.error('MongoDB Connection Error:', err.message));
require('dotenv').config();
const express = require('express');
const http = require('http');
const mongoose = require('mongoose');
const cors = require('cors');
const path = require('path');
const { Server } = require('socket.io');

const authRoutes = require('./routes/authRoutes');
const orderRoutes = require('./routes/orderRoutes');
const PrintOrder = require('./models/PrintOrder');

const app = express();
const server = http.createServer(app);

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST', 'PATCH', 'DELETE']
  }
});

// Socket.io instance ko routes mein accessible rakhne ke liye
app.set('io', io);

app.use(cors());
app.use(express.json());

// Request Logger: Har aane wali request ko terminal mein dikhane ke liye
app.use((req, res, next) => {
  console.log(`--> [${req.method}] ${req.url}`, req.body);
  next();
});

const PORT = process.env.PORT || 5000;

// Health check & public uploaded PDF/Excel files
app.get('/', (req, res) => {
  res.json({ status: 'OK', service: 'CampusInk Backend API + Live Tracking' });
});
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

app.use('/api/auth', authRoutes);
app.use('/api/orders', orderRoutes);

// --- LIVE BIKE TRACKING & SMART GATE-BELL SOCKET EVENTS ---
io.on('connection', (socket) => {
  console.log(`Socket connected: ${socket.id}`);

  // Customer, Admin aur Captain dono specific order room join karenge
  socket.on('joinOrderRoom', (orderId) => {
    if (!orderId) return;
    socket.join(`order_${orderId}`);
    console.log(`Socket ${socket.id} joined room order_${orderId}`);
  });

  // Captain phone se live GPS coordinates aate hi customer ko broadcast + DB update
  socket.on('riderLocationUpdate', async ({ orderId, lat, lng, heading, speedKmh }) => {
    if (!orderId || lat == null || lng == null) return;

    const payload = {
      orderId,
      lat: Number(lat),
      lng: Number(lng),
      heading: heading != null ? Number(heading) : undefined,
      speedKmh: speedKmh != null ? Number(speedKmh) : 0,
      updatedAt: new Date()
    };

    // Emit both events so LiveDeliveryMap and CustomerDashboard stay in sync
    io.to(`order_${orderId}`).emit('liveBikeLocation', payload);
    io.to(`order_${orderId}`).emit('riderLocationUpdate', payload);

    try {
      await PrintOrder.findByIdAndUpdate(orderId, {
        riderLocation: {
          lat: Number(lat),
          lng: Number(lng),
          updatedAt: new Date()
        }
      });
    } catch (err) {
      console.error('Rider location DB update error:', err.message);
    }
  });

  // 50m Proximity Auto Gate-Bell ya Manual Ring: Captain -> Customer Phone Alert
  socket.on('captainArrivedAtGate', ({ orderId, captainName, pin, message }) => {
    if (!orderId) return;

    const fallbackPin = String(orderId).replace(/\D/g, '').slice(-4).padStart(4, '7');
    const gatePayload = {
      orderId,
      captainName: captainName || 'Captain',
      pin: pin || fallbackPin,
      message: message || 'Captain aapke gate par printouts ke saath pahunch gaye hain!',
      timestamp: Date.now()
    };

    io.to(`order_${orderId}`).emit('captainArrivedAtGate', gatePayload);
    console.log(`Gate bell rung for order_${orderId} by ${gatePayload.captainName}`);
  });

  // Captain ya Admin se order status update aate hi us order room mein broadcast
  socket.on('orderStatusUpdated', async ({ orderId, status, riderName, riderPhone }) => {
    if (!orderId || !status) return;

    const updateFields = { status };
    if (riderName) updateFields.riderName = riderName;
    if (riderPhone) updateFields.riderPhone = riderPhone;

    io.to(`order_${orderId}`).emit('orderStatusUpdated', {
      orderId,
      status,
      riderName,
      riderPhone,
      updatedAt: new Date()
    });

    try {
      await PrintOrder.findByIdAndUpdate(orderId, updateFields);
    } catch (err) {
      console.error('Order status DB update error:', err.message);
    }
  });

  socket.on('disconnect', () => {
    console.log(`Socket disconnected: ${socket.id}`);
  });
});

mongoose.connect(process.env.MONGO_URI)
  .then(() => {
    console.log('Connected to MongoDB Atlas (CampusInk)');
    server.listen(PORT, '0.0.0.0', () => {
      console.log(`Server + Live Tracking running on http://0.0.0.0:${PORT}`);
    });
  })
  .catch((err) => console.error('MongoDB Connection Error:', err.message));