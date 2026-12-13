
async function sendOtpEmail(to, otp) {
  const apiKey = process.env.BREVO_API_KEY;
  const senderEmail = process.env.BREVO_SENDER_EMAIL;

  if (!apiKey || !senderEmail) {
    throw new Error('Brevo environment variables are missing');
  }

  const response = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'api-key': apiKey,
      'content-type': 'application/json'
    },
    body: JSON.stringify({
      sender: {
        name: 'CampusRent',
        email: senderEmail
      },
      to: [{ email: to }],
      subject: 'Your CampusRent OTP',
      htmlContent: `
        <div style="font-family:Arial;padding:20px">
          <h2>CampusRent Verification</h2>
          <p>Your verification code is:</p>
          <h1 style="letter-spacing:8px">${otp}</h1>
          <p>This OTP expires in 5 minutes.</p>
          <p>Do not share this code with anyone.</p>
        </div>
      `
    })
  });

  if (!response.ok) {
    const error = await response.text();
    console.error('Brevo API error:', response.status, error);
    throw new Error('Email delivery failed');
  }

  const result = await response.json();
  return { messageId: result.messageId };
}

module.exports = { sendOtpEmail };

async function sendListingInterestEmail(to,data){const apiKey=process.env.BREVO_API_KEY,senderEmail=process.env.BREVO_SENDER_EMAIL;if(!apiKey||!senderEmail)throw new Error('Email notifications are not configured.');const safe=v=>String(v||'').replace(/[&<>\"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','\"':'&quot;',\"'\":'&#39;'}[c]));const html='<div style="font-family:Arial,sans-serif;max-width:560px;margin:auto;padding:24px;color:#202020"><h2>Someone is interested in your item</h2><p>Hello '+safe(data.ownerName)+',</p><p><b>'+safe(data.buyerName)+'</b> ('+safe(data.buyerEmail)+') is interested in <b>'+safe(data.itemTitle)+'</b>.</p><p>Listed price: <b>₹'+safe(data.price)+'</b></p><p>Reply directly to the student using their email above.</p><p>— CampusRent</p></div>';const response=await fetch('https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{accept:'application/json','api-key':apiKey,'content-type':'application/json'},body:JSON.stringify({sender:{name:'CampusRent',email:senderEmail},to:[{email:to}],subject:'A student is interested in your CampusRent listing',htmlContent:html})});if(!response.ok){const detail=await response.text();console.error('Brevo listing email error:',response.status,detail);throw new Error('Could not send seller notification email.');}return {messageId:(await response.json()).messageId};}
module.exports.sendListingInterestEmail=sendListingInterestEmail;
