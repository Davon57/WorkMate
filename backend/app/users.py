from sqlalchemy import Boolean, String, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.orm import Mapped, mapped_column

from .mysql_reports import Base


class UserRecord(Base):
    __tablename__ = "workmate_users"
    __table_args__ = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}

    site: Mapped[str] = mapped_column(String(300), primary_key=True)
    username: Mapped[str] = mapped_column(String(190), primary_key=True)
    role: Mapped[str] = mapped_column(String(16))
    enabled: Mapped[bool] = mapped_column(Boolean)


class Users:
    def __init__(self, engine, admin_site, admin_username):
        self.engine = engine
        self.admin_site = admin_site.rstrip("/").lower()
        self.admin_username = admin_username.strip().lower()

    def is_owner(self, site, username):
        return bool(self.admin_username) and (site, username) == (self.admin_site, self.admin_username)

    def role(self, site, username):
        if self.is_owner(site, username):
            return "admin"
        with self.engine.connect() as connection:
            return connection.scalar(select(UserRecord.role).where(
                UserRecord.site == site, UserRecord.username == username, UserRecord.enabled.is_(True),
            ))

    def list(self, site):
        with self.engine.connect() as connection:
            rows = connection.execute(select(
                UserRecord.username, UserRecord.role, UserRecord.enabled,
            ).where(UserRecord.site == site).order_by(UserRecord.username))
            return [
                {"username": self.admin_username, "role": "admin", "enabled": True},
                *(dict(row) for row in rows.mappings() if not self.is_owner(site, row["username"])),
            ]

    def save(self, site, username, role, enabled):
        statement = insert(UserRecord).values(site=site, username=username, role=role, enabled=enabled)
        with self.engine.begin() as connection:
            connection.execute(statement.on_duplicate_key_update(role=role, enabled=enabled))
