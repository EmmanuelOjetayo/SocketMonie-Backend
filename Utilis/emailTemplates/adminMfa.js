const { wrapEmail, codeBlock, securityNote, escapeHtml } = require("./layout");

const adminMfaTemplate = (fullName, otp) => {
  const name = escapeHtml(fullName);

  const bodyHtml = `
            <p style="margin:0 0 14px 0;font-size:14px;line-height:1.65;">Hi ${name},</p>
            <p style="margin:0 0 18px 0;font-size:14px;line-height:1.65;">
              A sign-in was requested for your privileged SocketMonnie account.
              Enter the code below to complete sign-in. This code expires in <strong>5 minutes</strong>.
            </p>
            ${codeBlock(otp)}
            <p style="margin:0 0 18px 0;font-size:13px;line-height:1.6;color:#475569;">
              If you did not request this sign-in, delete this email and contact the platform administrator immediately.
            </p>
            ${securityNote()}
`;

  return wrapEmail({
    heading: "Privileged sign-in verification",
    bodyHtml,
    preheader: "Your admin sign-in code expires in 5 minutes.",
    tag: "Security",
    reason: "a privileged SocketMonnie sign-in was requested",
  });
};

module.exports = adminMfaTemplate;
