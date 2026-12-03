const mongoose = require('mongoose');

const financialRecordSchema = new mongoose.Schema(
    {
        originalOrderId: { type: String, required: true, unique: true },
        studentName: { type: String, default: 'Student' },
        phone: { type: String, default: '' },
        documentName: { type: String, required: true },
        pages: { type: Number, default: 1 },
        copies: { type: Number, default: 1 },
        totalPages: { type: Number, default: 1 },
        sheetsUsed: { type: Number, default: 1 },
        printType: { type: String, enum: ['B&W', 'Color'], default: 'B&W' },
        sides: { type: String, enum: ['Single', 'Double'], default: 'Single' },
        deliveryType: { type: String, enum: ['Pickup', 'Delivery'], default: 'Pickup' },
        deliveryCharge: { type: Number, default: 0 },
        paymentMode: { type: String, default: 'UPI' },
        freePagesUsed: { type: Number, default: 0 },
        totalPrice: { type: Number, required: true, default: 0 },
        riderName: { type: String, default: '' },
        status: { type: String, default: 'Pending' },
        deletedFromQueue: { type: Boolean, default: false },
        orderCreatedAt: { type: Date, default: Date.now },
        deletedAt: { type: Date, default: null }
    },
    { timestamps: true }
);

module.exports = mongoose.model('FinancialRecord', financialRecordSchema);