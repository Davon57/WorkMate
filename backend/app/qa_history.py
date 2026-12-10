from uuid import uuid4

from sqlalchemy import ForeignKey, Index, LargeBinary, String, Text, insert, select, update
from sqlalchemy.dialects.mysql import MEDIUMBLOB
from sqlalchemy.orm import Mapped, mapped_column

from .mysql_reports import Base


class Conversation(Base):
    __tablename__ = "workmate_qa_conversations"
    __table_args__ = (Index("ix_workmate_qa_owner", "site", "owner", "updated_at"),
                      {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"})

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    site: Mapped[str] = mapped_column(String(300))
    owner: Mapped[str] = mapped_column(String(190))
    project: Mapped[str] = mapped_column(String(120))
    title: Mapped[str] = mapped_column(String(120))
    created_at: Mapped[str] = mapped_column(String(40))
    updated_at: Mapped[str] = mapped_column(String(40))


class Turn(Base):
    __tablename__ = "workmate_qa_turns"
    __table_args__ = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    conversation_id: Mapped[str] = mapped_column(ForeignKey(Conversation.id), index=True)
    question: Mapped[str] = mapped_column(Text)
    answer: Mapped[str] = mapped_column(Text)
    created_at: Mapped[str] = mapped_column(String(40))


class Screenshot(Base):
    __tablename__ = "workmate_qa_screenshots"
    __table_args__ = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}

    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    turn_id: Mapped[str] = mapped_column(ForeignKey(Turn.id), index=True)
    position: Mapped[int]
    extension: Mapped[str] = mapped_column(String(4))
    content: Mapped[bytes] = mapped_column(LargeBinary().with_variant(MEDIUMBLOB(), "mysql"))


class QaHistory:
    def __init__(self, engine):
        self.engine = engine

    def list(self, site, owner):
        with self.engine.connect() as db:
            return [dict(row) for row in db.execute(select(
                Conversation.id, Conversation.project, Conversation.title, Conversation.updated_at,
            ).where(Conversation.site == site, Conversation.owner == owner)
                .order_by(Conversation.updated_at.desc(), Conversation.id.desc())).mappings()]

    def get(self, site, owner, identifier):
        with self.engine.connect() as db:
            conversation = db.execute(select(Conversation.id, Conversation.project, Conversation.title)
                                      .where(Conversation.id == identifier, Conversation.site == site,
                                             Conversation.owner == owner)).mappings().one_or_none()
            if conversation is None:
                return None
            turns = [dict(row, images=[]) for row in db.execute(select(
                Turn.id, Turn.question, Turn.answer, Turn.created_at,
            ).where(Turn.conversation_id == identifier).order_by(Turn.created_at, Turn.id)).mappings()]
            images_by_turn = {turn["id"]: turn["images"] for turn in turns}
            for image_id, turn_id in db.execute(select(Screenshot.id, Screenshot.turn_id)
                                               .join(Turn).where(Turn.conversation_id == identifier)
                                               .order_by(Screenshot.position)):
                images_by_turn[turn_id].append(image_id)
            return {**conversation, "turns": turns}

    def image(self, site, owner, identifier):
        with self.engine.connect() as db:
            return db.execute(select(Screenshot.extension, Screenshot.content).select_from(Screenshot)
                              .join(Turn).join(Conversation)
                              .where(Screenshot.id == identifier, Conversation.site == site,
                                     Conversation.owner == owner)).one_or_none()

    def completed_request(self, site, owner, request_id):
        with self.engine.connect() as db:
            return db.scalar(select(Conversation.id).join(Turn).where(
                Turn.id == request_id, Conversation.site == site, Conversation.owner == owner,
            ))

    def append(self, site, owner, identifier, project, question, answer, images, timestamp, request_id=None):
        turn = request_id or str(uuid4())
        with self.engine.begin() as db:
            if identifier is None:
                identifier = str(uuid4())
                title = " ".join(question.split())[:100] or "截图咨询"
                db.execute(insert(Conversation).values(id=identifier, site=site, owner=owner, project=project,
                                                        title=title, created_at=timestamp, updated_at=timestamp))
            else:
                updated = db.execute(update(Conversation).where(
                    Conversation.id == identifier, Conversation.site == site,
                    Conversation.owner == owner, Conversation.project == project,
                ).values(updated_at=timestamp))
                if not updated.rowcount:
                    raise LookupError("咨询会话不存在。")
            db.execute(insert(Turn).values(id=turn, conversation_id=identifier, question=question,
                                           answer=answer, created_at=timestamp))
            if images:
                db.execute(insert(Screenshot), [
                    {"id": str(uuid4()), "turn_id": turn, "position": position,
                     "extension": extension, "content": content}
                    for position, (extension, content) in enumerate(images)
                ])
        return self.get(site, owner, identifier)
