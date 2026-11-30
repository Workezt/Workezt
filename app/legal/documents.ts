export const legalDocuments = [
  {
    slug: "privacidad",
    title: "Aviso de privacidad",
    description: "Qué información maneja Workezt y cómo se usa al operar la plataforma.",
    sections: [
      { title: "Información de cuenta", text: "Workezt utiliza el nombre, el correo de acceso y la relación con una organización para autenticar usuarios, asignar permisos y operar el servicio. La plataforma utiliza una cookie de sesión y guarda en el navegador preferencias como el tema." },
      { title: "Datos de cada empresa", text: "Los datos que una empresa registra en sus módulos, importa o recibe mediante formularios se gestionan dentro de su espacio de trabajo. Las finalidades y el responsable de esos datos deben identificarse en la política de la empresa que los recoge." },
      { title: "Ejercicio de derechos", text: "Para datos de clientes, empleados u otros terceros registrados por una empresa, identifica primero a esa empresa y consulta su política. El canal oficial para solicitudes sobre la cuenta y la operación de Workezt está pendiente de confirmación." },
    ],
  },
  {
    slug: "tratamiento-de-datos",
    title: "Política de tratamiento de datos personales",
    description: "Finalidades, roles y derechos de los titulares en Colombia.",
    sections: [
      { title: "Responsable y encargado", text: "El responsable define para qué y cómo se tratan los datos personales. Si Workezt presta servicios de tratamiento por cuenta de una empresa, las instrucciones y obligaciones del encargado deben constar en el acuerdo aplicable. La razón social, domicilio y datos de contacto del responsable de los tratamientos propios de Workezt están pendientes de confirmación." },
      { title: "Finalidades del tratamiento", text: "La información de cuenta permite autenticar usuarios, gestionar accesos y registrar operaciones de administración. Los datos de negocio que registra una empresa se tratan conforme a las finalidades definidas por esa empresa y a las instrucciones que correspondan." },
      { title: "Derechos y solicitudes", text: "Los titulares pueden consultar, conocer, actualizar y rectificar sus datos, solicitar prueba de la autorización cuando proceda, conocer el uso de su información y solicitar su supresión o revocar la autorización cuando corresponda. La Ley 1581 también prevé la presentación de quejas ante la Superintendencia de Industria y Comercio una vez agotado el trámite ante el responsable o encargado." },
      { title: "Vigencia y conservación", text: "La fecha de entrada en vigor, la vigencia de las bases de datos, los plazos de conservación y el procedimiento interno de atención deben confirmarse antes de aprobar esta política." },
    ],
  },
  {
    slug: "terminos",
    title: "Términos de uso",
    description: "Condiciones de acceso, administración de cuentas e integraciones.",
    sections: [
      { title: "Acceso y uso de la cuenta", text: "Cada usuario utiliza su cuenta personal y los permisos asignados por su organización. Los administradores deben revisar esos permisos y mantener actualizada la lista de personas autorizadas." },
      { title: "Datos e integraciones", text: "La organización debe contar con la autorización o base aplicable para cargar y compartir datos. Las credenciales de acceso y claves API deben mantenerse en secreto. Cada integración debe usar sus propios permisos y su clave debe revocarse cuando deje de ser necesaria." },
      { title: "Condiciones del servicio", text: "El alcance de la suscripción, las tarifas, el soporte, la renovación, la terminación y la devolución o exportación de datos deben quedar definidos en el acuerdo comercial aplicable. La identificación de la entidad contratante y la vigencia de estos términos están pendientes de confirmación." },
    ],
  },
] as const;
