// Central error handler.
// The ORIGINAL error (Prisma etc.) is still printed in the backend terminal for debugging,
// but the user only ever sees a short, plain message.

const FIELD_NAMES = {
  isbn: 'ISBN',
  email: 'email',
  name: 'name',
  title: 'title',
  invoiceNumber: 'invoice number',
  date: 'date',
  companyId_bookId: 'company and book',
};

function friendlyField(target) {
  const key = Array.isArray(target) ? target.join('_') : target;
  if (!key) return null;
  if (FIELD_NAMES[key]) return FIELD_NAMES[key];
  const first = Array.isArray(target) ? target[0] : target;
  return FIELD_NAMES[first] || String(first).replace(/([A-Z])/g, ' $1').toLowerCase();
}

// Returns { status, message } for known database / request errors, or null.
function translate(err) {
  const code = err && err.code;
  const name = (err && err.name) || '';

  // --- Prisma: known request errors (have a P#### code) ---
  if (typeof code === 'string' && /^P\d{4}$/.test(code)) {
    switch (code) {
      case 'P2002': {
        const field = friendlyField(err.meta && err.meta.target);
        return { status: 409, message: field ? `This ${field} already exists. Please use a different one.` : 'This already exists. Please use a different value.' };
      }
      case 'P2003':
      case 'P2014':
        return { status: 409, message: 'This item is linked to other records (such as orders, books or stock), so the action cannot be completed. Remove or change the linked records first.' };
      case 'P2025':
        return { status: 404, message: 'That record was not found. It may have been deleted. Please refresh the page and try again.' };
      case 'P2000':
        return { status: 400, message: 'One of the values entered is too long. Please shorten it and try again.' };
      case 'P2011':
      case 'P2012':
        return { status: 400, message: 'Some required information is missing. Please fill in all required fields.' };
      case 'P2006':
      case 'P2007':
      case 'P2020':
        return { status: 400, message: 'One of the values entered is not valid. Please check the form and try again.' };
      case 'P2024':
      case 'P2028':
      case 'P2034':
        return { status: 503, message: 'The system is busy right now. Please try again in a moment.' };
      case 'P1000':
      case 'P1001':
      case 'P1002':
      case 'P1008':
      case 'P1017':
        return { status: 503, message: 'Cannot reach the database right now. Please check your connection and try again in a moment.' };
      default:
        return { status: 500, message: 'Something went wrong while saving. Please try again.' };
    }
  }

  // --- Prisma: other error classes ---
  if (name === 'PrismaClientValidationError')
    return { status: 400, message: 'Some of the information is missing or not valid. Please check the form and try again.' };
  if (name === 'PrismaClientInitializationError')
    return { status: 503, message: 'Cannot reach the database right now. Please try again in a moment.' };
  if (name === 'PrismaClientUnknownRequestError' || name === 'PrismaClientRustPanicError')
    return { status: 500, message: 'Something went wrong while saving. Please try again.' };

  // --- Bad JSON sent to the server ---
  if (err && (err.type === 'entity.parse.failed' || err instanceof SyntaxError))
    return { status: 400, message: 'The information sent was not valid. Please check the form and try again.' };
  if (err && err.type === 'entity.too.large')
    return { status: 413, message: 'The data you sent is too large.' };

  // --- File upload errors (multer) ---
  if (name === 'MulterError')
    return { status: 400, message: 'The file could not be uploaded. Please check the file and try again.' };

  return null;
}

function errorHandler(err, req, res, next) {
  // Full original error stays in the backend terminal only
  console.error(`[${req.method} ${req.originalUrl}]`, err);

  const mapped = translate(err);
  if (mapped) return res.status(mapped.status).json({ success: false, message: mapped.message });

  // Our own deliberate errors (status 4xx with a readable message) are shown as they are
  if (err && err.status && err.status >= 400 && err.status < 500 && err.message)
    return res.status(err.status).json({ success: false, message: err.message });

  // Anything else (TypeError, unexpected crash...) gets a generic message
  return res.status(500).json({ success: false, message: 'Something went wrong. Please try again. If it keeps happening, contact support.' });
}

module.exports = errorHandler;
