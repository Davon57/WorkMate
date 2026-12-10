from sqlalchemy import Boolean, String, insert, select, update
from sqlalchemy.orm import Mapped, mapped_column

from .mysql_reports import Base
from .qa import RemoteRepository


class Project(Base):
    __tablename__ = "workmate_qa_projects"
    __table_args__ = {"mysql_charset": "utf8mb4", "mysql_collate": "utf8mb4_bin"}

    site: Mapped[str] = mapped_column(String(300), primary_key=True)
    name: Mapped[str] = mapped_column(String(120), primary_key=True)
    url: Mapped[str] = mapped_column(String(2048))
    branch: Mapped[str | None] = mapped_column(String(250))
    username: Mapped[str | None] = mapped_column(String(190))
    enabled: Mapped[bool] = mapped_column(Boolean)


class QaProjects:
    def __init__(self, engine):
        self.engine = engine

    def seed(self, site, projects):
        with self.engine.begin() as db:
            existing = set(db.scalars(select(Project.name).where(Project.site == site)))
            for name, repository in projects.items():
                if name in existing:
                    continue
                if isinstance(repository, RemoteRepository):
                    url, branch, username = repository.url, repository.branch, repository.username
                else:
                    url, branch, username = repository, None, None
                db.execute(insert(Project).values(site=site, name=name, url=url, branch=branch,
                                                  username=username, enabled=True))

    def list(self, site):
        with self.engine.connect() as db:
            return [dict(row) for row in db.execute(select(
                Project.name, Project.url, Project.branch, Project.username, Project.enabled,
            ).where(Project.site == site).order_by(Project.name)).mappings()]

    def enabled_names(self, site):
        with self.engine.connect() as db:
            return list(db.scalars(select(Project.name).where(Project.site == site, Project.enabled.is_(True))
                                   .order_by(Project.name)))

    def active_repository(self, site, name):
        with self.engine.connect() as db:
            result = db.execute(select(Project.url, Project.branch, Project.username).where(
                Project.site == site, Project.name == name, Project.enabled.is_(True),
            )).one_or_none()
            if result is None:
                return None
            return RemoteRepository(*result) if result.branch else result.url

    def save(self, site, name, repository, enabled, editing):
        values = {"url": repository.url, "branch": repository.branch,
                  "username": repository.username, "enabled": enabled}
        with self.engine.begin() as db:
            if editing:
                return bool(db.execute(update(Project).where(Project.site == site, Project.name == name)
                                       .values(**values)).rowcount)
            db.execute(insert(Project).values(site=site, name=name, **values))
            return True

    def set_enabled(self, site, name, enabled):
        with self.engine.begin() as db:
            return bool(db.execute(update(Project).where(Project.site == site, Project.name == name)
                                   .values(enabled=enabled)).rowcount)
