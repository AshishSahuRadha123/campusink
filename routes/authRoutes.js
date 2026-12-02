const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { protect } = require('../middleware/authMiddleware');

const router = express.Router();

const addDays = (days) => {
  const date = new Date();
  date.setDate(date.getDate() + days);
  return date;
};

router.post('/register', async (req, res) => {
  try {
    const { name, email, phone, password, role, appliedReferralCode } = req.body;

    const existing = await User.findOne({ email });
    if (existing) return res.status(400).json({ message: 'Email already registered' });

    const hashedPassword = await bcrypt.hash(password, 10);

    const cleanFirstName = name.trim().split(' ')[0].toUpperCase().replace(/[^A-Z]/g, '');
    const last4 = phone.slice(-4);
    let referralCode = `${cleanFirstName}${last4}`;

    const codeExists = await User.findOne({ referralCode });
    if (codeExists) {
      referralCode = `${cleanFirstName}${last4}${Math.floor(10 + Math.random() * 90)}`;
    }

    const initialRewards = [];
    let validReferrerCode = null;

    if (appliedReferralCode) {
      const referrer = await User.findOne({ referralCode: appliedReferralCode.trim().toUpperCase() });
      if (!referrer) {
        return res.status(400).json({ message: 'Invalid Referral Code' });
      }
      validReferrerCode = referrer.referralCode;
      initialRewards.push({
        freePages: 10,
        reason: `Joined via ${referrer.referralCode}`,
        minPaidPages: 25,
        expiryDate: addDays(7),
        status: 'Active'
      });
    }

    const user = await User.create({
      name,
      email,
      phone,
      password: hashedPassword,
      role: role || 'customer',
      referralCode,
      referredBy: validReferrerCode,
      rewards: initialRewards
    });

    res.status(201).json({ message: 'Registered successfully', referralCode: user.referralCode });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const user = await User.findOne({ email });
    if (!user) return res.status(400).json({ message: 'Invalid email or password' });

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ message: 'Invalid email or password' });

    const token = jwt.sign({ id: user._id, role: user.role }, process.env.JWT_SECRET, { expiresIn: '1d' });

    res.json({
      token,
      user: { id: user._id, name: user.name, email: user.email, role: user.role }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.get('/me', protect, async (req, res) => {
  try {
    const user = await User.findById(req.user.id).select('-password');
    if (!user) return res.status(404).json({ message: 'User not found' });

    const now = new Date();
    let updated = false;
    user.rewards.forEach((reward) => {
      if (reward.status === 'Active' && new Date(reward.expiryDate) < now) {
        reward.status = 'Expired';
        updated = true;
      }
    });

    if (updated) await user.save();
    res.json(user);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
router.post('/captain/register', async (req, res) => {
  try {
    const { name, email, phone, password, appliedReferralCode } = req.body;

    if (!name || !email || !phone || !password) {
      return res.status(400).json({ message: 'Name, email, phone, and password are required' });
    }

    const normalizedEmail = String(email).toLowerCase().trim();
    const existing = await User.findOne({ email: normalizedEmail });
    if (existing) {
      return res.status(400).json({ message: 'Email already registered' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const cleanFirstName =
      String(name).trim().split(' ')[0].toUpperCase().replace(/[^A-Z]/g, '') || 'CAP';
    const last4 = String(phone).trim().slice(-4);
    let referralCode = `${cleanFirstName}${last4}`;

    const codeExists = await User.findOne({ referralCode });
    if (codeExists) {
      referralCode = `${cleanFirstName}${last4}${Math.floor(10 + Math.random() * 90)}`;
    }

    let validReferrerCode = null;
    if (appliedReferralCode && String(appliedReferralCode).trim()) {
      const referrer = await User.findOne({
        referralCode: String(appliedReferralCode).trim().toUpperCase()
      });
      if (!referrer) {
        return res.status(400).json({ message: 'Invalid Referral Code' });
      }
      validReferrerCode = referrer.referralCode;
    }

    const captain = await User.create({
      name: String(name).trim(),
      email: normalizedEmail,
      phone: String(phone).trim(),
      password: hashedPassword,
      role: 'captain',
      referralCode,
      referredBy: validReferrerCode,
      rewards: []
    });

    const token = jwt.sign(
      { id: captain._id, role: captain.role },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    res.status(201).json({
      message: 'Captain registered successfully',
      token,
      user: {
        id: captain._id,
        name: captain.name,
        email: captain.email,
        phone: captain.phone,
        role: captain.role,
        referralCode: captain.referralCode
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

router.post('/captain/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    const normalizedEmail = String(email || '').toLowerCase().trim();

    const user = await User.findOne({ email: normalizedEmail });
    if (!user) {
      return res.status(400).json({ message: 'Invalid email or password' });
    }

    if (user.role !== 'captain') {
      return res.status(403).json({ message: 'Access denied: Captain account required' });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      return res.status(400).json({ message: 'Invalid email or password' });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: '1d' }
    );

    res.json({
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        phone: user.phone,
        role: user.role,
        referralCode: user.referralCode
      }
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});
// Step 1: Verify Email + Phone Number & generate reset code
router.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);

    if (!email || !phone) {
      return res.status(400).json({ message: 'Email aur registered phone number dono zaroori hain.' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: 'Is email se koi account nahi mila.' });
    }

    const savedPhone = String(user.phone || '').replace(/\D/g, '').slice(-10);
    if (!savedPhone || savedPhone !== phone) {
      return res.status(400).json({ message: 'Phone number is email ke account se match nahi kar raha.' });
    }

    const otp = String(Math.floor(100000 + Math.random() * 900000));
    user.resetOtp = otp;
    user.resetOtpExpires = new Date(Date.now() + 10 * 60 * 1000); // 10 mins
    await user.save();

    // Optional: Agar Railway par EMAIL_USER aur EMAIL_PASS set hai toh email bhi bhej dega
    let emailSent = false;
    if (process.env.EMAIL_USER && process.env.EMAIL_PASS) {
      try {
        const nodemailer = require('nodemailer');
        const transporter = nodemailer.createTransport({
          service: 'gmail',
          auth: {
            user: process.env.EMAIL_USER,
            pass: process.env.EMAIL_PASS
          }
        });
        await transporter.sendMail({
          from: `"CampusInk Xerox" <${process.env.EMAIL_USER}>`,
          to: user.email,
          subject: 'CampusInk Password Reset Code',
          text: `Aapka CampusInk password reset code hai: ${otp} (10 minutes ke liye valid).`
        });
        emailSent = true;
      } catch (mailErr) {
        console.error('Reset email error:', mailErr.message);
      }
    }

    res.json({
      message: emailSent
        ? 'Email aur phone verified! Reset code aapke email par bhej diya gaya hai.'
        : 'Email aur registered phone number verified! Ab naya password set karein.',
      emailSent,
      // Jab SMTP configured na ho tab frontend ko direct code mil jaye taaki user atak na jaye
      verificationCode: emailSent ? undefined : otp
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

// Step 2: Reset Password using Email + Phone + Code
router.post('/reset-password', async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    const phone = String(req.body.phone || '').replace(/\D/g, '').slice(-10);
    const code = String(req.body.code || '').trim();
    const newPassword = String(req.body.newPassword || '');

    if (!email || !phone || !newPassword) {
      return res.status(400).json({ message: 'Saari details bharna zaroori hai.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ message: 'Naya password kam se kam 6 characters ka hona chahiye.' });
    }

    const user = await User.findOne({ email });
    if (!user) {
      return res.status(404).json({ message: 'Account nahi mila.' });
    }

    const savedPhone = String(user.phone || '').replace(/\D/g, '').slice(-10);
    if (!savedPhone || savedPhone !== phone) {
      return res.status(400).json({ message: 'Registered phone number galat hai.' });
    }

    if (
      !user.resetOtp ||
      user.resetOtp !== code ||
      !user.resetOtpExpires ||
      user.resetOtpExpires < new Date()
    ) {
      return res.status(400).json({ message: 'Verification code galat ya expire ho gaya hai. Dobara try karein.' });
    }

    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(newPassword, salt);
    user.resetOtp = '';
    user.resetOtpExpires = null;
    await user.save();

    res.json({ message: 'Password successfully reset ho gaya! Ab naye password se login karein.' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
});

module.exports = router;