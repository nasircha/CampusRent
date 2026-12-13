
const router = require('express').Router();
const { z } = require('zod');
const prisma = require('../db');
const { requireAuth } = require('../middleware/auth');

router.use(requireAuth);


function directChatPair(a, b) {
  return a < b ? { starterId: a, receiverId: b } : { starterId: b, receiverId: a };
}


// Merge all item-specific conversations into one direct chat per student pair.
// Archived conversations are skipped so copied messages are never duplicated.
async function consolidateRentalConversations(userId) {
  const rows = await prisma.conversation.findMany({
    where: { archivedAt: null, OR: [{ renterId: userId }, { item: { ownerId: userId } }] },
    include: { item: { select: { ownerId: true } }, messages: { orderBy: { createdAt: 'asc' } } }
  });
  const groups = new Map();
  for (const row of rows) {
    const otherId = row.renterId === userId ? row.item.ownerId : row.renterId;
    if (otherId === userId) continue;
    if (!groups.has(otherId)) groups.set(otherId, []);
    groups.get(otherId).push(row);
  }
  for (const [otherId, chats] of groups) {
    const pair = directChatPair(userId, otherId);
    await prisma.$transaction(async tx => {
      const direct = await tx.directChat.upsert({
        where: { starterId_receiverId: pair }, create: pair, update: {}
      });
      for (const old of chats) {
        for (const msg of old.messages) {
          await tx.directChatMessage.create({
            data: {
              chatId: direct.id, senderId: msg.senderId, body: msg.body,
              createdAt: msg.createdAt, seenAt: msg.seenAt
            }
          });
        }
        await tx.conversation.update({ where: { id: old.id }, data: { archivedAt: new Date() } });
      }
      await tx.directChat.update({ where: { id: direct.id }, data: { updatedAt: new Date() } });
    });
  }
}

// Search verified Gmail accounts by the part before @gmail.com.
router.get('/users/search', async (req, res, next) => {
  try {
    const q = String(req.query.q || '').trim().toLowerCase();
    if (!/^[a-z0-9._]{3,30}$/.test(q)) {
      return res.json({ users: [] });
    }
    const users = await prisma.user.findMany({
      where: {
        id: { not: req.user.id },
        emailVerified: true,
        email: { startsWith: q, endsWith: '@gmail.com' }
      },
      select: { id: true, name: true, college: true, email: true },
      take: 10,
      orderBy: { name: 'asc' }
    });
    res.json({ users: users.map(u => ({
      id: u.id, name: u.name, college: u.college,
      emailHint: u.email.split('@')[0].slice(0, 2) + '•••@gmail.com'
    })) });
  } catch (error) { next(error); }
});

// Direct-message requests: inbox and sent requests.
router.get('/requests', async (req, res, next) => {
  try {
    const rows = await prisma.directMessageRequest.findMany({
      where: { OR: [{ receiverId: req.user.id }, { senderId: req.user.id }] },
      include: {
        sender: { select: { id: true, name: true, college: true, profilePhoto: true } },
        receiver: { select: { id: true, name: true, college: true, profilePhoto: true } }
      },
      orderBy: { createdAt: 'desc' }
    });
    res.json({ requests: rows });
  } catch (error) { next(error); }
});

router.post('/requests', async (req, res, next) => {
  try {
    const parsed = z.object({ userId: z.string().min(1) }).safeParse(req.body || {});
    if (!parsed.success || parsed.data.userId === req.user.id)
      return res.status(400).json({ error: 'Choose another student.' });
    const target = await prisma.user.findFirst({
      where: { id: parsed.data.userId, emailVerified: true, email: { endsWith: '@gmail.com' } },
      select: { id: true }
    });
    if (!target) return res.status(404).json({ error: 'Verified Gmail account not found.' });
    const pair = directChatPair(req.user.id, target.id);
    const existingChat = await prisma.directChat.findUnique({ where: { starterId_receiverId: pair } });
    if (existingChat) return res.status(409).json({ error: 'You are already connected. Find the chat in Messages.' });
    const request = await prisma.directMessageRequest.upsert({
      where: { senderId_receiverId: { senderId: req.user.id, receiverId: target.id } },
      create: { senderId: req.user.id, receiverId: target.id },
      update: { status: 'pending' }
    });
    res.status(201).json({ request });
  } catch (error) { next(error); }
});

router.patch('/requests/:id', async (req, res, next) => {
  try {
    const parsed = z.object({ decision: z.enum(['approved', 'declined']) }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Choose approve or decline.' });
    const request = await prisma.directMessageRequest.findUnique({ where: { id: req.params.id } });
    if (!request || request.receiverId !== req.user.id)
      return res.status(404).json({ error: 'Message request not found.' });
    if (request.status !== 'pending')
      return res.status(409).json({ error: 'This request has already been handled.' });
    const updated = await prisma.$transaction(async tx => {
      const row = await tx.directMessageRequest.update({
        where: { id: request.id }, data: { status: parsed.data.decision }
      });
      if (parsed.data.decision === 'approved') {
        const pair = directChatPair(request.senderId, request.receiverId);
        await tx.directChat.upsert({
          where: { starterId_receiverId: pair },
          create: pair, update: {}
        });
      }
      return row;
    });
    res.json({ request: updated });
  } catch (error) { next(error); }
});

// Accepted personal chats.
// Start a direct chat immediately; no approval or request workflow.
router.post('/direct/start', async (req, res, next) => {
  try {
    const parsed = z.object({ userId: z.string().min(1) }).safeParse(req.body || {});
    if (!parsed.success || parsed.data.userId === req.user.id)
      return res.status(400).json({ error: 'Choose another student.' });
    const target = await prisma.user.findFirst({
      where: { id: parsed.data.userId, emailVerified: true, email: { endsWith: '@gmail.com' } },
      select: { id: true }
    });
    if (!target) return res.status(404).json({ error: 'Verified Gmail account not found.' });
    const pair = directChatPair(req.user.id, target.id);
    const chat = await prisma.directChat.upsert({
      where: { starterId_receiverId: pair }, create: pair, update: {}
    });
    res.status(200).json({ chat });
  } catch (error) { next(error); }
});

router.get('/direct', async (req, res, next) => {
  try {
    await consolidateRentalConversations(req.user.id);
    const chats = await prisma.directChat.findMany({
      where: { OR: [{ starterId: req.user.id }, { receiverId: req.user.id }] },
      include: {
        starter: { select: { id: true, name: true, college: true, profilePhoto: true } },
        receiver: { select: { id: true, name: true, college: true, profilePhoto: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1 }
      },
      orderBy: { updatedAt: 'desc' }
    });
    const chatsWithUnread = await Promise.all(chats.map(async chat => ({
      ...chat,
      unreadCount: await prisma.directChatMessage.count({
        where: { chatId: chat.id, senderId: { not: req.user.id }, seenAt: null }
      })
    })));
    res.json({ chats: chatsWithUnread });
  } catch (error) { next(error); }
});

router.get('/direct/:id/messages', async (req, res, next) => {
  try {
    const chat = await prisma.directChat.findUnique({ where: { id: req.params.id } });
    if (!chat || (chat.starterId !== req.user.id && chat.receiverId !== req.user.id))
      return res.status(404).json({ error: 'Chat not found.' });
    const now = new Date();
    await prisma.directChatMessage.updateMany({
      where: { chatId: chat.id, senderId: { not: req.user.id }, seenAt: null },
      data: { seenAt: now }
    });
    const messages = await prisma.directChatMessage.findMany({
      where: { chatId: chat.id },
      include: { sender: { select: { id: true, name: true, profilePhoto: true } } },
      orderBy: { createdAt: 'asc' }
    });
    const otherId = chat.starterId === req.user.id ? chat.receiverId : chat.starterId;
    const other = await prisma.user.findUnique({
      where: { id: otherId }, select: { id: true, name: true, college: true, profilePhoto: true }
    });
    res.json({ chat, other, messages });
  } catch (error) { next(error); }
});

router.post('/direct/:id/messages', async (req, res, next) => {
  try {
    const parsed = z.object({ body: z.string().trim().min(1).max(2000) }).safeParse(req.body || {});
    if (!parsed.success) return res.status(400).json({ error: 'Message must contain 1 to 2000 characters.' });
    const chat = await prisma.directChat.findUnique({ where: { id: req.params.id } });
    if (!chat || (chat.starterId !== req.user.id && chat.receiverId !== req.user.id))
      return res.status(404).json({ error: 'Chat not found.' });
    const message = await prisma.$transaction(async tx => {
      const created = await tx.directChatMessage.create({
        data: { chatId: chat.id, senderId: req.user.id, body: parsed.data.body },
        include: { sender: { select: { id: true, name: true, profilePhoto: true } } }
      });
      await tx.directChat.update({ where: { id: chat.id }, data: { updatedAt: new Date() } });
      return created;
    });
    res.status(201).json({ message });
  } catch (error) { next(error); }
});

// Get all conversations
router.get('/', async (req, res, next) => {
  try {
    const conversations = await prisma.conversation.findMany({
      where: {
        archivedAt: null,
        OR: [
          { renterId: req.user.id },
          { item: { ownerId: req.user.id } }
        ]
      },
      include: {
        item: {
          select: {
            id: true,
            title: true,
            photo: true,
            ownerId: true,
            owner: { select: { id: true, name: true, profilePhoto: true } }
          }
        },
        renter: { select: { id: true, name: true, profilePhoto: true } },
        messages: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: {
            sender: { select: { id: true, name: true, profilePhoto: true } }
          }
        }
      },
      orderBy: { updatedAt: 'desc' }
    });

    const conversationsWithUnread = await Promise.all(
      conversations.map(async function(c) {
        const isRenter = c.renterId === req.user.id;

        const lastReadAt = isRenter
          ? c.renterLastReadAt
          : c.ownerLastReadAt;

        const unreadCount = await prisma.message.count({
          where: {
            conversationId: c.id,
            senderId: { not: req.user.id },
            ...(lastReadAt ? {
              createdAt: { gt: lastReadAt }
            } : {})
          }
        });

        return {
          ...c,
          unreadCount: unreadCount
        };
      })
    );

    res.json({ conversations: conversationsWithUnread });
  } catch (error) {
    next(error);
  }
});

// Start or find a conversation for an item
router.post('/', async (req, res, next) => {
  try {
    const parsed = z.object({ itemId: z.string().min(1) }).safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Valid item ID is required.' });
    const item = await prisma.item.findUnique({
      where: { id: parsed.data.itemId },
      select: { id: true, title: true, ownerId: true, status: true }
    });
    if (!item || item.status === 'deleted') return res.status(404).json({ error: 'Listing not found.' });
    if (item.ownerId === req.user.id) return res.status(400).json({ error: 'You cannot message yourself.' });
    const pair = directChatPair(req.user.id, item.ownerId);
    const chat = await prisma.$transaction(async tx => {
      const direct = await tx.directChat.upsert({
        where: { starterId_receiverId: pair }, create: pair, update: {}
      });
      const legacy = await tx.conversation.findMany({
        where: { itemId: item.id, renterId: req.user.id, archivedAt: null },
        include: { messages: { orderBy: { createdAt: 'asc' } } }
      });
      for (const old of legacy) {
        for (const msg of old.messages) {
          await tx.directChatMessage.create({
            data: { chatId: direct.id, senderId: msg.senderId, body: msg.body, createdAt: msg.createdAt, seenAt: msg.seenAt }
          });
        }
        await tx.conversation.update({ where: { id: old.id }, data: { archivedAt: new Date() } });
      }
      // Add a listing opener only when this student pair has no chat history.
      const messageCount = await tx.directChatMessage.count({ where: { chatId: direct.id } });
      if (messageCount === 0) {
        await tx.directChatMessage.create({
          data: { chatId: direct.id, senderId: req.user.id, body: 'I’m interested in your listing: ' + item.title }
        });
      }
      await tx.directChat.update({ where: { id: direct.id }, data: { updatedAt: new Date() } });
      return direct;
    });
    res.status(200).json({ chat });
  } catch (error) { next(error); }
});

// Get messages in a conversation

router.get('/:id/messages', async (req, res, next) => {
  try {
    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
      include: {
        item: {
          select: {
            id: true,
            title: true,
            ownerId: true,
            owner: { select: { id: true, name: true, profilePhoto: true } }
          }
        },
        renter: { select: { id: true, name: true, profilePhoto: true } }
      }
    });

    if (
      !conversation ||
      (conversation.renterId !== req.user.id &&
       conversation.item.ownerId !== req.user.id)
    ) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }

    const now = new Date();

    const readField = conversation.renterId === req.user.id
      ? 'renterLastReadAt'
      : 'ownerLastReadAt';

    await prisma.$transaction([
      prisma.conversation.update({
        where: { id: conversation.id },
        data: { [readField]: now }
      }),
      prisma.message.updateMany({
        where: {
          conversationId: conversation.id,
          senderId: { not: req.user.id },
          seenAt: null
        },
        data: { seenAt: now }
      })
    ]);

    const messages = await prisma.message.findMany({
      where: { conversationId: conversation.id },
      include: {
        sender: { select: { id: true, name: true, profilePhoto: true } }
      },
      orderBy: { createdAt: 'asc' }
    });

    res.json({ conversation, messages });
  } catch (error) {
    next(error);
  }
});


// Send a message
router.post('/:id/messages', async (req, res, next) => {
  try {
    const parsed = z.object({
      body: z.string().trim().min(1).max(2000)
    }).safeParse(req.body || {});

    if (!parsed.success) {
      return res.status(400).json({
        error: 'Message must contain 1 to 2000 characters.'
      });
    }

    const conversation = await prisma.conversation.findUnique({
      where: { id: req.params.id },
      include: {
        item: { select: { ownerId: true } }
      }
    });

    if (
      !conversation ||
      (conversation.renterId !== req.user.id &&
       conversation.item.ownerId !== req.user.id)
    ) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    if (conversation.archivedAt) return res.status(409).json({ error: 'This rental chat is closed. Choose the item again from Browse to message.' });

    const now = new Date();
    const readField = conversation.renterId === req.user.id
      ? 'renterLastReadAt'
      : 'ownerLastReadAt';

    const message = await prisma.$transaction(async tx => {
      const created = await tx.message.create({
        data: {
          conversationId: conversation.id,
          senderId: req.user.id,
          body: parsed.data.body
        },
        include: {
          sender: { select: { id: true, name: true, profilePhoto: true } }
        }
      });

      await tx.conversation.update({
        where: { id: conversation.id },
        data: { [readField]: now }
      });

      return created;
    });

    res.status(201).json({ message });
  } catch (error) {
    next(error);
  }
});

module.exports = router;
