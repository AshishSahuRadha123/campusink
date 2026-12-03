const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const PrintOrder = require('../models/PrintOrder');
const FinancialRecord = require('../models/FinancialRecord');
const User = require('../models/User');
const { protect, adminOnly } = require('../middleware/authMiddleware');

const router = express.Router();

// Ensure uploads directory exists
const uploadDir = path.join(__dirname, '..', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// Multer Storage & File Filter (PDF, CSV & Excel only)
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    cb(null, uniqueSuffix + path.extname(file.originalname));
  }
});

const fileFilter = (req, file, cb) => {
  const allowedExt = /pdf|xlsx|xls|csv/;
  const extMatch = allowedExt.test(path.extname(file.originalname).toLowerCase());
  if (extMatch) {
    cb(null, true);
  } else {
    cb(new Error('Only PDF, CSV, and Excel (.xlsx, .xls) files are allowed!'));
  }
};

const upload = multer({ storage, fileFilter });

const addDays = (days) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
};

// Helper: Save or update immutable financial record in MongoDB
const upsertFinancialVault = async (orderDoc, extraFields = {}) => {
  try {
    if (!orderDoc?._id) return;
    const populated =
      orderDoc.customer && typeof orderDoc.customer === 'object' && orderDoc.customer.name
        ? orderDoc
        : await PrintOrder.findById(orderDoc._id).populate('customer', 'name phone');

    const src = populated || orderDoc;
    const pages = Math.max(1, Number(src.pages) || 1);
    const copies = Math.max(1, Number(src.copies) || 1);
    const totalPages = pages * copies;
    const sheetsUsed = src.sides === 'Double' ? Math.ceil(pages / 2) * copies : totalPages;

    await FinancialRecord.findOneAndUpdate(
      { originalOrderId: String(src._id) },
      {
        originalOrderId: String(src._id),
        studentName: src.customer?.name || extraFields.studentName || 'Student',
        phone: src.customer?.phone || extraFields.phone || '',
        documentName: src.documentName || 'Document',
        pages,
        copies,
        totalPages,
        sheetsUsed,
        printType: src.printType || 'B&W',
        sides: src.sides || 'Single',
        deliveryType: src.deliveryType || 'Pickup',
        deliveryCharge: src.deliveryType === 'Delivery' ? Number(src.deliveryCharge ?? 15) : 0,
        paymentMode: src.paymentMode || 'UPI',
        freePagesUsed: Number(src.freePagesUsed) || 0,
        totalPrice: Number(src.totalPrice) || 0,
        riderName: src.riderName || '',
        status: src.status || 'Pending',
        orderCreatedAt: src.createdAt || new Date(),
        ...extraFields
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    console.error('Financial vault sync error:', err.message);
  }
};

// Place Print Order (Customer file upload OR Admin counter online print order)
router.post('/', protect, upload.single('documentFile'), async (req, res) => {
  try {
    const {
      documentName,
      fileUrl: bodyFileUrl,
      pages,
      copies,
      printType,
      sides,
      binding,
      notes,
      paymentMode,
      selectedRewardId,
      customerName,
      phone,
      totalPrice: bodyTotalPrice,
      deliveryType,
      deliveryAddress,
      deliveryCharge,
      dropLocation,
      riderPhone
    } = req.body;

    const numPages = Math.max(1, Number(pages) || 1);
    const numCopies = Math.max(1, Number(copies) || 1);
    const cleanPrintType = printType === 'Color' ? 'Color' : 'B&W';
    const cleanSides = sides === 'Double' ? 'Double' : 'Single';
    const cleanBinding = ['Spiral', 'Hard'].includes(binding) ? binding : 'None';
    const cleanDeliveryType = deliveryType === 'Delivery' ? 'Delivery' : 'Pickup';
    const cleanDeliveryCharge =
      cleanDeliveryType === 'Delivery' ? Math.max(0, Number(deliveryCharge) || 15) : 0;

    let parsedDropLocation = { lat: 19.0664, lng: 72.8265 };
    if (dropLocation) {
      try {
        const rawDrop = typeof dropLocation === 'string' ? JSON.parse(dropLocation) : dropLocation;
        if (
          rawDrop &&
          Number.isFinite(Number(rawDrop.lat)) &&
          Number.isFinite(Number(rawDrop.lng))
        ) {
          parsedDropLocation = { lat: Number(rawDrop.lat), lng: Number(rawDrop.lng) };
        }
      } catch {
        // fallback to default campus coordinates
      }
    }

    let targetCustomerId = req.user.id;

    if (req.user.role === 'admin' && customerName) {
      let student = null;
      if (phone) {
        student = await User.findOne({ phone: String(phone).trim() });
      }
      if (!student) {
        student = await User.findById(req.user.id);
      }
      if (student) {
        targetCustomerId = student._id;
      }
    }

    const baseUrl = `${req.headers['x-forwarded-proto'] || req.protocol}://${req.get('host')}`;
    const fileUrl = req.file ? `${baseUrl}/uploads/${req.file.filename}` : bodyFileUrl || '';

    if (!req.file && !documentName) {
      return res.status(400).json({ message: 'Please provide a document name or upload a file.' });
    }

    const user = await User.findById(req.user.id);
    const totalBillablePages = numPages * numCopies;
    let freePagesUsed = 0;

    if (selectedRewardId && user) {
      if (cleanPrintType !== 'B&W') {
        return res
          .status(400)
          .json({ message: 'Free pages apply strictly to standard B&W prints only.' });
      }

      const reward = user.rewards.id(selectedRewardId);
      if (!reward || reward.status !== 'Active' || new Date(reward.expiryDate) < new Date()) {
        return res.status(400).json({ message: 'Selected reward is invalid or expired.' });
      }

      if (totalBillablePages < reward.minPaidPages) {
        return res.status(400).json({
          message: `Minimum ${reward.minPaidPages} B&W pages required to redeem this reward.`
        });
      }

      freePagesUsed = Math.min(reward.freePages, totalBillablePages);
      reward.status = 'Used';
      await user.save();
    }

    const payablePages = Math.max(0, totalBillablePages - freePagesUsed);
    const ratePerPage = cleanPrintType === 'Color' ? 5 : 1;
    const bindingCharge = cleanBinding === 'Spiral' ? 25 : cleanBinding === 'Hard' ? 60 : 0;
    const calculatedPrice = payablePages * ratePerPage + bindingCharge + cleanDeliveryCharge;
    const finalPrice =
      req.user.role === 'admin' &&
      bodyTotalPrice !== undefined &&
      !Number.isNaN(Number(bodyTotalPrice))
        ? Number(bodyTotalPrice)
        : calculatedPrice;

    const finalDocName =
      req.user.role === 'admin' && customerName
        ? `${documentName} (${customerName.trim()})`
        : documentName || req.file?.originalname;

    const order = await PrintOrder.create({
      customer: targetCustomerId,
      documentName: finalDocName,
      fileUrl,
      pages: numPages,
      copies: numCopies,
      printType: cleanPrintType,
      sides: cleanSides,
      binding: cleanBinding,
      notes: notes || '',
      paymentMode: ['Cash', 'Due'].includes(paymentMode) ? paymentMode : 'UPI',
      freePagesUsed,
      totalPrice: finalPrice,
      deliveryType: cleanDeliveryType,
      deliveryAddress: cleanDeliveryType === 'Delivery' ? String(deliveryAddress || '').trim() : '',
      deliveryCharge: cleanDeliveryCharge,
      dropLocation: parsedDropLocation,
      riderPhone: riderPhone || ''
    });

    // Lock into Permanent Financial Vault immediately
    await upsertFinancialVault(order, {
      studentName: customerName?.trim() || user?.name || 'Student',
      phone: phone?.trim() || user?.phone || ''
    });

    // Notify Admin Dashboard in real-time
    const io = req.app.get('io');
    if (io) {
      io.emit('newOrderCreated', { orderId: order._id, documentName: order.documentName });
    }

    res.status(201).json(order);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin: Import CSV Orders
router.post('/import-csv', protect, adminOnly, upload.single('file'), async (req, res) => {
  try {
    let rows = [];
    if (req.body?.rows) {
      rows = typeof req.body.rows === 'string' ? JSON.parse(req.body.rows) : req.body.rows;
    }

    if (!Array.isArray(rows) || rows.length === 0) {
      return res.status(400).json({ message: 'No valid CSV rows found.' });
    }

    const createdOrders = [];
    for (const row of rows) {
      const docName =
        row['document'] || row['documentname'] || row['file'] || 'Imported_Document.pdf';
      const pages = Math.max(1, Number(row['pages']) || 1);
      const copies = Math.max(1, Number(row['copies']) || 1);
      const printType = String(row['type'] || row['printtype'] || 'B&W')
        .toLowerCase()
        .includes('color')
        ? 'Color'
        : 'B&W';
      const sides = String(row['sides'] || 'Single')
        .toLowerCase()
        .includes('double')
        ? 'Double'
        : 'Single';
      const amount = Number(
        String(row['amount (inr)'] || row['amount'] || row['totalprice'] || '').replace(
          /[^\d.]/g,
          ''
        )
      );
      const computedAmount =
        Number.isFinite(amount) && amount >= 0
          ? amount
          : pages * copies * (printType === 'Color' ? 5 : 1);

      const studentLabel = row['student name'] || row['studentname'] || row['name'] || '';
      const created = await PrintOrder.create({
        customer: req.user.id,
        documentName: studentLabel ? `${docName} (${studentLabel})` : docName,
        fileUrl: '',
        pages,
        copies,
        printType,
        sides,
        freePagesUsed: Number(row['free pages used'] || row['freepagesused'] || 0) || 0,
        totalPrice: computedAmount,
        status: [
          'Pending',
          'Printing',
          'Ready for Pickup',
          'Out for Delivery',
          'Completed'
        ].includes(row['status'])
          ? row['status']
          : 'Pending'
      });

      await upsertFinancialVault(created, {
        studentName: studentLabel || 'CSV Import',
        phone: row['phone'] || ''
      });
      createdOrders.push(created);
    }

    res.status(201).json({ message: 'CSV imported successfully', count: createdOrders.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/my-orders', protect, async (req, res) => {
  const orders = await PrintOrder.find({ customer: req.user.id }).sort({ createdAt: -1 });
  res.json(orders);
});

router.get('/all', protect, adminOnly, async (req, res) => {
  const orders = await PrintOrder.find()
    .populate('customer', 'name email phone referralCode')
    .sort({ createdAt: -1 });

  // Backfill any pre-existing orders into Permanent Financial Vault automatically
  await Promise.all(orders.map((o) => upsertFinancialVault(o)));

  res.json(orders);
});

// Admin: Get Permanent Financial Vault (Includes deleted orders' financial details!)
router.get('/financial-vault', protect, adminOnly, async (req, res) => {
  try {
    const records = await FinancialRecord.find().sort({ orderCreatedAt: -1 });
    res.json(records);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Captain: Get delivery orders
router.get('/captain/orders', protect, async (req, res) => {
  try {
    if (!['captain', 'admin'].includes(String(req.user?.role || '').toLowerCase())) {
      return res.status(403).json({ message: 'Captain access only' });
    }

    const deliveryFilter = {
      $or: [
        { deliveryType: 'Delivery' },
        { status: { $in: ['Out for Delivery', 'Ready for Delivery'] } }
      ]
    };

    const query =
      req.user.role === 'captain' && req.user.phone
        ? {
            $and: [
              deliveryFilter,
              {
                $or: [
                  { riderPhone: req.user.phone },
                  { riderPhone: '' },
                  { riderPhone: null },
                  { riderPhone: { $exists: false } }
                ]
              }
            ]
          }
        : deliveryFilter;

    const orders = await PrintOrder.find(query)
      .populate('customer', 'name phone')
      .sort({ createdAt: -1 });

    res.json(orders);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/rewards-ledger', protect, adminOnly, async (req, res) => {
  try {
    const users = await User.find({ role: 'customer' });
    const ledger = [];

    users.forEach((u) => {
      u.rewards.forEach((r) => {
        ledger.push({
          studentName: u.name,
          phone: u.phone,
          referralCode: u.referralCode,
          freePages: r.freePages,
          reason: r.reason,
          expiryDate: r.expiryDate,
          status: r.status
        });
      });
    });

    ledger.sort((a, b) => new Date(b.expiryDate) - new Date(a.expiryDate));
    res.json(ledger);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Admin or Captain: Update Order Status
router.patch('/:id/status', protect, async (req, res) => {
  try {
    const role = String(req.user?.role || '').toLowerCase();
    if (!['admin', 'captain'].includes(role)) {
      return res.status(403).json({ message: 'Access denied: Admin or Captain required' });
    }

    const { status, riderPhone } = req.body;
    const order = await PrintOrder.findById(req.params.id);
    if (!order) return res.status(404).json({ message: 'Order not found' });

    const wasAlreadyCompleted = order.status === 'Completed';
    if (status) {
      order.status = status;
    }
    if (riderPhone !== undefined) {
      order.riderPhone = String(riderPhone).trim();
    }
    await order.save();
    await upsertFinancialVault(order);

    const io = req.app.get('io');
    if (io) {
      io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: order.status
      });
    }

    if (order.status === 'Completed' && !wasAlreadyCompleted) {
      const student = await User.findById(order.customer);
      if (student) {
        const totalOrderPages = order.pages * order.copies;

        if (totalOrderPages >= 100) {
          student.rewards.push({
            freePages: 15,
            reason: '100+ Pages Print Milestone',
            minPaidPages: 20,
            expiryDate: addDays(20),
            status: 'Active'
          });
        } else if (totalOrderPages >= 50) {
          student.rewards.push({
            freePages: 5,
            reason: '50+ Pages Print Milestone',
            minPaidPages: 10,
            expiryDate: addDays(15),
            status: 'Active'
          });
        }

        student.completedOrdersCount += 1;
        if (student.completedOrdersCount % 5 === 0) {
          student.rewards.push({
            freePages: 20,
            reason: `5th Order Stamp Card Bonus (#${student.completedOrdersCount})`,
            minPaidPages: 10,
            expiryDate: addDays(30),
            status: 'Active'
          });
        }

        if (student.referredBy && !student.referralRewardClaimed && totalOrderPages >= 25) {
          const referrer = await User.findOne({ referralCode: student.referredBy });
          if (referrer) {
            student.referralRewardClaimed = true;
            referrer.rewards.push({
              freePages: 10,
              reason: `Referred ${student.name}`,
              minPaidPages: 10,
              expiryDate: addDays(15),
              status: 'Active'
            });

            const currentMonth = new Date().toISOString().slice(0, 7);
            if (referrer.lastReferralMonth === currentMonth) {
              referrer.monthlyReferrals += 1;
            } else {
              referrer.lastReferralMonth = currentMonth;
              referrer.monthlyReferrals = 1;
            }

            if (referrer.monthlyReferrals === 3) {
              referrer.rewards.push({
                freePages: 30,
                reason: 'Super Referrer Bonus (3 Friends in 1 Month)',
                minPaidPages: 10,
                expiryDate: addDays(30),
                status: 'Active'
              });
            }

            await referrer.save();
          }
        }

        await student.save();
      }
    }

    res.json(order);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Delete Print Order from Queue — Financial Record stays permanently saved in MongoDB!
router.delete('/:id', protect, async (req, res) => {
  try {
    const order = await PrintOrder.findById(req.params.id).populate('customer', 'name phone');
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    const currentUserId = String(req.user?._id || req.user?.id || '');
    const orderOwnerId = String(order.customer?._id || order.customer || '');
    const isOwner = Boolean(currentUserId && orderOwnerId && currentUserId === orderOwnerId);

    if (!isAdmin && !isOwner) {
      return res
        .status(403)
        .json({ message: 'Access denied: you can only delete your own order' });
    }

    // Preserve complete financial details in Permanent FinancialRecord before removing order
    await upsertFinancialVault(order, {
      deletedFromQueue: true,
      deletedAt: new Date()
    });

    if (order.fileUrl) {
      const filePart = order.fileUrl.split('/uploads/')[1];
      if (filePart) {
        const cleanFileName = path.basename(filePart);
        const filePath = path.join(uploadDir, cleanFileName);
        fs.unlink(filePath, (err) => {
          if (err && err.code !== 'ENOENT') {
            console.error('Failed to delete uploaded file:', err.message);
          }
        });
      }
    }

    await PrintOrder.findByIdAndDelete(req.params.id);
    res.json({
      message: 'Order deleted from queue; financial details permanently preserved',
      id: req.params.id
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Update Print Order details
router.patch('/:id', protect, async (req, res) => {
  try {
    const order = await PrintOrder.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const isAdmin = String(req.user?.role || '').toLowerCase() === 'admin';
    const currentUserId = String(req.user?._id || req.user?.id || '');
    const orderOwnerId = String(order.customer?._id || order.customer || '');
    const isOwner = Boolean(currentUserId && orderOwnerId && currentUserId === orderOwnerId);

    if (!isAdmin && !isOwner) {
      return res
        .status(403)
        .json({ message: 'Access denied: you can only update your own order' });
    }

    const {
      documentName,
      pages,
      copies,
      printType,
      sides,
      notes,
      deliveryType,
      deliveryAddress
    } = req.body;

    if (documentName !== undefined && String(documentName).trim()) {
      order.documentName = String(documentName).trim();
    }
    if (pages !== undefined) {
      order.pages = Math.max(1, Number(pages) || 1);
    }
    if (copies !== undefined) {
      order.copies = Math.max(1, Number(copies) || 1);
    }
    if (printType !== undefined) {
      order.printType = printType === 'Color' ? 'Color' : 'B&W';
    }
    if (sides !== undefined) {
      order.sides = sides === 'Double' ? 'Double' : 'Single';
    }
    if (notes !== undefined) {
      order.notes = String(notes).trim();
    }
    if (deliveryType !== undefined) {
      order.deliveryType = deliveryType === 'Delivery' ? 'Delivery' : 'Pickup';
      order.deliveryCharge = order.deliveryType === 'Delivery' ? 15 : 0;
    }
    if (deliveryAddress !== undefined) {
      order.deliveryAddress = String(deliveryAddress).trim();
    }

    if (order.status !== 'Completed') {
      const totalBillablePages = order.pages * order.copies;
      const freePagesUsed = Math.min(Number(order.freePagesUsed) || 0, totalBillablePages);
      const payablePages = Math.max(0, totalBillablePages - freePagesUsed);
      const ratePerPage = order.printType === 'Color' ? 5 : 1;
      const bindingCharge = order.binding === 'Spiral' ? 25 : order.binding === 'Hard' ? 60 : 0;
      order.totalPrice = payablePages * ratePerPage + bindingCharge + (order.deliveryCharge || 0);
    }

    await order.save();
    await upsertFinancialVault(order);
    res.json(order);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Captain: Accept a delivery order
router.post('/:id/accept', protect, async (req, res) => {
  try {
    const role = String(req.user?.role || '').toLowerCase();
    if (!['captain', 'admin'].includes(role)) {
      return res.status(403).json({ message: 'Captain access only' });
    }

    const captainUser = await User.findById(req.user.id).select(
      'name phone vehicleType vehicleNumber role'
    );
    if (!captainUser) {
      return res.status(404).json({ message: 'Captain profile not found' });
    }

    const order = await PrintOrder.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Order not found' });
    }

    const captainPhone = String(captainUser.phone || '').trim();
    const alreadyAcceptedByOther =
      order.riderPhone &&
      captainPhone &&
      String(order.riderPhone).trim() !== captainPhone &&
      ['Out for Delivery', 'Completed'].includes(order.status);

    if (alreadyAcceptedByOther) {
      return res.status(409).json({
        message: `Order already accepted by ${order.riderName || 'another captain'}.`,
        order
      });
    }

    order.status = order.status === 'Completed' ? 'Completed' : 'Out for Delivery';
    order.riderName = captainUser.name || 'CampusInk Captain';
    order.riderPhone = captainPhone;
    order.vehicleType = captainUser.vehicleType || 'Bike';
    order.vehicleNumber = captainUser.vehicleNumber || '';

    await order.save();
    await upsertFinancialVault(order);

    const io = req.app.get('io');
    if (io) {
      const payload = {
        orderId: order._id,
        status: order.status,
        riderName: order.riderName,
        riderPhone: order.riderPhone,
        vehicleType: order.vehicleType,
        vehicleNumber: order.vehicleNumber
      };
      io.to(`order_${order._id}`).emit('orderAccepted', payload);
      io.to(`order_${order._id}`).emit('orderStatusUpdated', {
        orderId: order._id,
        status: order.status,
        riderName: order.riderName,
        riderPhone: order.riderPhone
      });
      io.emit('captainOrderClaimed', payload);
    }

    res.json({
      message: 'Order accepted successfully',
      order
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;