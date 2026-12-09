import argparse
import json
import re
from pathlib import Path

from sqlalchemy import JSON, Boolean, String, create_engine, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.engine import make_url
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

from .storage import data_directory, report_key


class Base(DeclarativeBase):
    pass


class ReportRecord(Base):
    __tablename__ = "workmate_reports"
    __table_args__ = {"mysql_engine": "InnoDB", "mysql_charset": "utf8mb4"}

    ticket_key: Mapped[str] = mapped_column(String(64), primary_key=True)
    history: Mapped[bool] = mapped_column(Boolean, primary_key=True)
    payload: Mapped[dict | list] = mapped_column(JSON, nullable=False)


def database_engine(url):
    parsed = make_url(url)
    if parsed.drivername != "mysql+pymysql" or not parsed.database:
        raise ValueError("WORKMATE_DATABASE_URL 必须使用 mysql+pymysql 并指定数据库名。")
    return create_engine(
        parsed.update_query_dict({"charset": "utf8mb4"}),
        pool_pre_ping=True,
        pool_recycle=1800,
        hide_parameters=True,
        connect_args={"connect_timeout": 5, "read_timeout": 15, "write_timeout": 15},
    )


class MySQLReports:
    def __init__(self, url):
        self.engine = database_engine(url)

    def initialize(self):
        Base.metadata.create_all(self.engine)

    def close(self):
        self.engine.dispose()

    def read(self, session, identifier, history=False):
        key = report_key(session, identifier)
        with self.engine.connect() as connection:
            payload = connection.scalar(
                select(ReportRecord.payload).where(
                    ReportRecord.ticket_key == key, ReportRecord.history == history,
                )
            )
        return ([] if history else None) if payload is None else payload

    def write(self, session, identifier, payload, history=False):
        statement = insert(ReportRecord).values(
            ticket_key=report_key(session, identifier), history=history, payload=payload,
        )
        with self.engine.begin() as connection:
            connection.execute(statement.on_duplicate_key_update(payload=statement.inserted.payload))

    def import_directory(self, directory):
        if not directory.is_dir():
            raise FileNotFoundError(directory)
        with self.engine.begin() as connection:
            count = 0
            for path in sorted(directory.iterdir()):
                matched = re.fullmatch(r"([a-f0-9]{64})\.json(\.changes)?", path.name)
                if not matched or not path.is_file():
                    continue
                key, suffix = matched.groups()
                history = bool(suffix)
                payload = json.loads(path.read_text(encoding="utf-8"))
                if not isinstance(payload, list if history else dict):
                    raise ValueError(f"报告格式不正确：{path.name}")
                statement = insert(ReportRecord).values(ticket_key=key, history=history, payload=payload)
                connection.execute(statement.on_duplicate_key_update(ticket_key=ReportRecord.ticket_key))
                count += 1
        return count


def main():
    import os

    parser = argparse.ArgumentParser(description="将 WorkMate 的本地报告导入 MySQL。")
    parser.add_argument("--source", type=Path, help="报告目录，默认沿用 WorkMate 配置")
    args = parser.parse_args()
    url = os.environ.get("WORKMATE_DATABASE_URL")
    if not url:
        parser.error("请设置 WORKMATE_DATABASE_URL。")
    reports = MySQLReports(url)
    try:
        reports.initialize()
        count = reports.import_directory(args.source or data_directory())
    finally:
        reports.close()
    print(f"已处理 {count} 份文件，数据库中已有记录保留原值。")


if __name__ == "__main__":
    main()
