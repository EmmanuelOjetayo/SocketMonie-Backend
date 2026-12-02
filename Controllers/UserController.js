const { UserService } = require("../Services/UserService.js")
const { DraftService } = require("../Services/DraftService");

const GetUserDraft = async (req, res) => {
  try {
    const kind = req.query.kind === "onboarding" ? "onboarding" : "loan_application";
    const draft = await DraftService.GetUserDraftService(req.user._id, kind);
    return res.status(200).json({ success: true, data: { draft: draft } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Failed to load draft",
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const SaveUserDraft = async (req, res) => {
  try {
    const kind = req.body?.kind === "onboarding" ? "onboarding" : "loan_application";
    const draft = await DraftService.SaveUserDraftService(req.user._id, kind, req.body?.data);
    return res.status(200).json({ success: true, message: "Draft saved", data: { draft } });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Failed to save draft",
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const DeleteUserDraft = async (req, res) => {
  try {
    await DraftService.DeleteUserDraftService(req.user._id);
    return res.status(200).json({ success: true, message: "Draft cleared" });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Failed to clear draft",
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const AcceptTerms = async (req, res) => {
  try {
    const { termsAccepted, privacyAccepted } = req.body;
    const result = await UserService.AcceptTermsService(req.user._id, termsAccepted, privacyAccepted);
    return res.status(200).json({
      success: true,
      message: "Terms and Conditions and Privacy Policy accepted.",
      data: { user: result.user },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : "Failed to accept terms",
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const GetUserInfo = async (req, res) => {
  try {
    const userObj = await UserService.UserInfo(req.user._id)

    if (!userObj) {
    return res.status(404).json({
        success: false,
        message: "User not found"
    });
}

    return res.status(200).json({ success: true, data: { user: userObj } });
  } catch (error) {
    return res.status(500).json({ success: false, message: "Server error" });
  }
};


const KYCUpload = async (req, res) => {
  try {

  const response = await UserService.KYCUploadService(req.body, req.file, req.user._id)

    return res.status(200).json({
      success: true,
      message: 'KYC Document uploaded successfully! \n Please refresh for update',
      data: response
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : 'Failed to upload KYC document',
      error: err.statusCode ? undefined : err.message,
    });
  }
};

// PIN-protected KYC read: req.user comes from routeProtect and is the only
// identity used by the service, so request parameters cannot select a record.
const ViewKycDetails = async (req, res) => {
  try {
    const response = await UserService.ViewKycService(req.body?.pin, req.user._id);
    return res.status(200).json({
      success: true,
      message: 'Transaction PIN verified.',
      data: { kyc: response },
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : 'Failed to load KYC details',
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const UploadProfilePicture = async (req, res) => {
  try {
    const response = await UserService.UploadProfilePictureService(req.file, req.user._id);
    return res.status(200).json({
      success: true,
      message: 'Profile picture updated successfully.',
      data: response,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : 'Failed to upload profile picture',
      error: err.statusCode ? undefined : err.message,
    });
  }
};

const DeleteProfilePicture = async (req, res) => {
  try {
    const response = await UserService.DeleteProfilePictureService(req.user._id);
    return res.status(200).json({
      success: true,
      message: response.alreadyDeleted
        ? 'No profile picture was set.'
        : 'Profile picture removed successfully.',
      data: response,
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({
      success: false,
      message: err.statusCode ? err.message : 'Failed to remove profile picture',
      error: err.statusCode ? undefined : err.message,
    });
  }
};


const SetPin = async (req, res) => {
  try {
    
    const response = await UserService.SetPinService(req.body, req.user._id)

    return res.status(200).json({ success: true, message: 'Transaction PIN created successfully!', data: response});
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};


const ChangePin = async (req, res) => {
  try {
    const response = await UserService.ChangePinService(req.body, req.user._id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    })

    return res.status(200).json({ success: true, message: "Transaction PIN changed successfully.", data: response });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};


const updateBankDetails = async (req,res)=>{
  try{
    const response = await UserService.BankDetailService(req.body, req.user._id)
    res.json({
      success:true,
      message: response?.bankDetails?.verificationStatus === "verified" ? "Bank account verified and saved" : "Bank account saved with manual verification",
      data: response
    });


  }catch(error){
    return res.status(error.statusCode || 500).json({
      success: false,
      message: error.message,
    });

  }

}

// Forgot PIN
const forgotPin = async (req, res) => {
  try {
    const result = await UserService.ForgotPin(req.body);

    return res.status(200).json({
      success: true,
      message: result?.message || "If an account exists for that email, a PIN reset OTP has been sent. Please check your inbox or spam/junk folder if you don't see it.",
    });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
};

// Reset PIN
const resetPin = async (req, res) => {
  try {

    await UserService.ResetPin(req.body, req.user._id, {
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    });

    return res.status(200).json({ success: true, message: "Transaction PIN reset successfully." });
  } catch (err) {
    return res.status(err.statusCode || 500).json({ success: false, message: err.message });
  }
}
const updateProfile = async(req,res)=>{
try{

  const response = await UserService.UpdateProfile(req.body, req.user._id)

  res.json({success:true,message:"Profile updated successfully", data:response });


}catch(error){
return res.status(error.statusCode || 500).json({
  success: false,
  message: error.message,
})

}

}



const UpdatePersonalInfo = async (req, res) => {
  try {

    const response = await UserService.UpdatePersonalInfo(req.body, req.user._id)

    return res.status(200).json({
      success:true,
      message:"Personal information updated successfully.\n Please Refresh to see changes",
      data:response
    });


  } catch(error){

    return res.status(error.statusCode || 500).json({
      success:false,
      message: error.statusCode ? error.message : "Server error updating personal information",
      error: error.statusCode ? undefined : error.message
    });

  }
};


module.exports = { GetUserInfo, KYCUpload, ViewKycDetails, SetPin, ChangePin, updateBankDetails, forgotPin, resetPin, UpdatePersonalInfo, updateProfile, GetUserDraft, SaveUserDraft, DeleteUserDraft, AcceptTerms, UploadProfilePicture, DeleteProfilePicture };