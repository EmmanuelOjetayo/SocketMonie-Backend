const joi = require("joi")

const AppError = require("../Utilis/AppError");
const formatValidationError = require("../Utilis/formatValidationError");
const kycSchema = joi.object({
  documentType: joi.string().valid('nin', 'voters_card', 'passport', 'drivers_license').required(),
  nin: joi.string().pattern(/^\d{11}$/).required(), // NIN is the sole national identity number collected
}).options({ stripUnknown: true });

const KYCUploadValidate = (req, res, next) => {
        if (!req.file) throw new AppError('Please upload a document file', 400);

    const { error, value } = kycSchema.validate(req.body);
    if (error) {
        throw new AppError(formatValidationError(error), 400);
        }

    req.body = value;
    next();
}


const pinSchema = joi.object({
  pin: joi.string().length(4).pattern(/^[0-9]+$/).required(),
});

const SetPinValidate = (req, res, next) => {
    const { error, value } = pinSchema.validate(req.body);
     if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();

}

// Verify an existing Transaction PIN before a sensitive read (e.g. KYC view).
// Uses the same 4-digit PIN contract as SetPin — never a password or OTP.
const VerifyPinValidate = (req, res, next) => {
    const { error, value } = pinSchema.validate(req.body);
    if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}

const bankDetailsSchema = joi.object({
  bankName: joi.string().trim().required(),
  bankCode: joi.string().trim().required(),
  accountName: joi.string().trim().min(2).max(100).pattern(/^[A-Za-z .'-]+$/).required(),
  accountNumber: joi.string().trim().pattern(/^\d{10}$/).required(),
  verificationStatus: joi.string().valid("verified", "manual", "unverified").optional(),
  verificationSource: joi.string().valid("flutterwave", "manual").optional(),
});


const BankDetailsValidate = (req, res, next) => {
    const { error, value } = bankDetailsSchema.validate(req.body, { abortEarly: false, stripUnknown: true });
     if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}



const forgotPinSchema = joi.object({
  email: joi.string().email().required(),
});

const resetPinSchema = joi.object({
  email: joi.string().email().required(),
  otp: joi.string().length(4).required(),
  newPin: joi.string().length(4).pattern(/^[0-9]+$/).required(),
});

// Change (rotate) Transaction PIN — authenticated member must supply the
// current PIN plus the new PIN (confirmation optional server-side, but must
// match when supplied).
const changePinSchema = joi.object({
  currentPin: joi.string().length(4).pattern(/^[0-9]+$/).required(),
  newPin: joi.string().length(4).pattern(/^[0-9]+$/).required(),
  confirmNewPin: joi.string().length(4).pattern(/^[0-9]+$/).optional(),
});


const ForgotPinValidate = (req, res, next) => {
    const { error, value } = forgotPinSchema.validate(req.body);
     if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}

const ResetPinValidate = (req, res, next) => {
    const { error, value } = resetPinSchema.validate(req.body);
     if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}

const ChangePinValidate = (req, res, next) => {
    const { error, value } = changePinSchema.validate(req.body);
    if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}


const UpdatePersonalInfoSchema = joi.object({
  fullName: joi.string().trim().min(2).max(100),
  phone: joi.string().trim().pattern(/^[0-9+\-\s()]+$/).min(7).max(20),
  dateOfBirth: joi.date().iso(),
  gender: joi.string().valid("male", "female"),
  address: joi.string().trim().min(5).max(255),
  stateOfOrigin: joi.string().trim(),
  occupation: joi.string().trim(),
  monthlySavingsCommitment: joi.number().min(5000),
}).min(1);


const UpdatePersonalInfoValidate = (req, res, next) => {
    const { error, value } = UpdatePersonalInfoSchema.validate(req.body);
     if (error) {
      throw new AppError(formatValidationError(error), 400);
    }

    req.body = value;
    next();
}

const UserValidator = {
    KYCUploadValidate,
    VerifyPinValidate,
    SetPinValidate,
    BankDetailsValidate,
    ResetPinValidate,
    ForgotPinValidate,
    ChangePinValidate,
    UpdatePersonalInfoValidate
}
module.exports = UserValidator;