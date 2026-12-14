from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, model_validator


class AccountSecurityRequest(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)

    identificacion: str = Field(min_length=1, max_length=64)


class AccountSecurityStatus(BaseModel):
    identificacion: str
    bloqueada: bool
    bloqueada_hasta: datetime | None = None
    motivo: str | None = None
    mensaje: str


class AdministrativeAccountStatus(BaseModel):
    identificacion: str
    nombre_completo: str
    mensaje: str


class AdministrativePasswordChangeRequest(AccountSecurityRequest):
    nueva_contrasena: str = Field(pattern=r"^[0-9]{6}$")
    confirmar_contrasena: str = Field(pattern=r"^[0-9]{6}$")

    @model_validator(mode="after")
    def passwords_must_match(self) -> "AdministrativePasswordChangeRequest":
        if self.nueva_contrasena != self.confirmar_contrasena:
            raise ValueError("La nueva contraseña y su confirmación no coinciden.")
        return self


class AdministrativePasswordChangeResponse(BaseModel):
    identificacion: str
    mensaje: str


class UserAccountLookupRequest(AccountSecurityRequest):
    pass


class UserAccountLookupResponse(BaseModel):
    identificacion: str
    nombre_completo: str
    tipo_personal: str
    tiene_codigo_operador: bool
    ya_tiene_usuario: bool
    puede_crear: bool
    mensaje: str


class UserAccountCreateRequest(AccountSecurityRequest):
    rol_id: int = Field(ge=1, le=3)
    confirmar_operador_sin_codigo: bool = False


class UserAccountCreateResponse(BaseModel):
    identificacion: str
    rol_id: int
    mensaje: str
